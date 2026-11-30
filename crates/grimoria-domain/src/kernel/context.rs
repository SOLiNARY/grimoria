//! Deterministic execution context shared by command specs.

use grimoria_wire::Wtf16;

use crate::kernel::canonical::canonical_state_json;
use crate::state::State;

/// FNV-1a over UTF-16 units, matching the TypeScript `hashString`.
pub fn legacy_hash(text: &Wtf16) -> u32 {
    let mut hash = 2_166_136_261u32;
    for unit in text.as_code_units() {
        hash ^= u32::from(*unit);
        hash = hash.wrapping_mul(16_777_619);
    }
    hash
}

/// Mulberry32 seeded generator, matching the TypeScript engine.
#[derive(Clone, Debug)]
pub struct SeededRandom {
    value: u32,
}

impl SeededRandom {
    pub fn new(seed: u32) -> Self {
        Self { value: seed }
    }

    pub fn next_value(&mut self) -> f64 {
        self.value = self.value.wrapping_add(0x6d2b_79f5);
        let value = self.value;
        let mut t = (value ^ (value >> 15)).wrapping_mul(1 | value);
        t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t)) ^ t;
        f64::from(t ^ (t >> 14)) / 4_294_967_296.0
    }
}

/// Deterministic inputs for one command execution.
#[derive(Clone, Debug)]
pub struct ExecutionContext {
    pub id: Wtf16,
    pub at: Wtf16,
    pub ruleset_version: Wtf16,
    pub ruleset: crate::rulesets::RulesetVersion,
    pub seed: u32,
    pub random: SeededRandom,
}

impl ExecutionContext {
    /// Builds the historical command context. The host seed is not part of the
    /// historical derivation: the seed comes from the command id, its legacy
    /// fingerprint and the canonical pre-command state.
    pub fn new(
        id: Wtf16,
        at: Wtf16,
        ruleset_version: Wtf16,
        fingerprint: &Wtf16,
        state: &State,
    ) -> Self {
        let seed = execution_seed(&id, fingerprint, state);
        let ruleset = ruleset_version
            .to_utf8()
            .ok()
            .and_then(|version| crate::rulesets::RulesetVersion::parse(&version))
            .unwrap_or_else(|| {
                crate::rulesets::RulesetVersion::parse(crate::rulesets::STEP_CHOICE_LOG).unwrap()
            });
        Self {
            id,
            at,
            ruleset_version,
            ruleset,
            seed,
            random: SeededRandom::new(seed),
        }
    }

    pub fn next_random(&mut self) -> f64 {
        self.random.next_value()
    }

    /// Draws one short base-36 id suffix, matching the TypeScript id factory.
    pub fn next_id_suffix(&mut self, length: usize) -> String {
        id_suffix_from(self.random.next_value(), length)
    }
}

/// Seed derived from command id, fingerprint and canonical state.
pub fn execution_seed(id: &Wtf16, fingerprint: &Wtf16, state: &State) -> u32 {
    let state_hash = legacy_hash(&Wtf16::from_utf8(&canonical_state_json(state)));
    let mut text = id.clone();
    text.push_unit(u16::from(b'|'));
    for unit in fingerprint.as_code_units() {
        text.push_unit(*unit);
    }
    text.push_unit(u16::from(b'|'));
    for digit in state_hash.to_string().bytes() {
        text.push_unit(u16::from(digit));
    }
    legacy_hash(&text)
}

/// First `length` fractional base-36 digits of a value in `[0, 1)`.
pub fn id_suffix_from(value: f64, length: usize) -> String {
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if length == 0 || value == 0.0 {
        return String::new();
    }
    let scaled = value * 4_294_967_296.0;
    if scaled >= 0.0 && scaled.fract() == 0.0 && scaled <= 4_294_967_295.0 {
        let numerator = scaled as u128;
        let denominator = 4_294_967_296u128;
        let mut power = 1u128;
        for digits in 1..=16 {
            power *= 36;
            let mut rounded = numerator * power / denominator;
            let remainder = numerator * power % denominator;
            if remainder * 2 >= denominator {
                rounded += 1;
            }
            if rounded == 0 || rounded >= power {
                continue;
            }
            let candidate = round_ratio_to_f64(rounded, power);
            if candidate.to_bits() == value.to_bits() {
                let mut text = String::with_capacity(digits);
                let mut rest = rounded;
                for _ in 0..digits {
                    text.push(DIGITS[(rest % 36) as usize] as char);
                    rest /= 36;
                }
                let text: String = text.chars().rev().collect();
                return text.trim_end_matches('0').chars().take(length).collect();
            }
        }
    }
    let precision = length.max(12);
    let mut remaining = value;
    let mut suffix = String::with_capacity(precision);
    for _ in 0..precision {
        remaining *= 36.0;
        let digit = remaining.floor().clamp(0.0, 35.0) as usize;
        suffix.push(DIGITS[digit] as char);
        remaining -= digit as f64;
    }
    while suffix.ends_with('0') {
        suffix.pop();
    }
    suffix.truncate(length);
    suffix
}

/// Rounds a positive rational below one to the nearest finite `f64`.
fn round_ratio_to_f64(numerator: u128, denominator: u128) -> f64 {
    let bits_numerator = 128 - numerator.leading_zeros();
    let bits_denominator = 128 - denominator.leading_zeros();
    let mut exponent = bits_numerator as i32 - bits_denominator as i32;
    let below = if exponent < 0 {
        numerator << (-exponent) < denominator
    } else {
        numerator < denominator << exponent
    };
    if below {
        exponent -= 1;
    }
    let mut quotient = 0u128;
    let mut remainder = numerator;
    for _ in 0..(52 - exponent) {
        remainder <<= 1;
        quotient <<= 1;
        if remainder >= denominator {
            remainder -= denominator;
            quotient |= 1;
        }
    }
    if remainder * 2 >= denominator {
        quotient += 1;
    }
    if quotient >= 1u128 << 53 {
        quotient >>= 1;
        exponent += 1;
    }
    quotient as f64 * 2f64.powi(exponent - 52)
}

/// Volatile fields removed from domain equality.
pub const VOLATILE_FIELDS: [&str; 9] = [
    "storageError",
    "revision",
    "updatedAt",
    "createdAt",
    "applied",
    "journal",
    "migratedFrom",
    "log",
    "corrections",
];

pub fn is_volatile(field_name: &str) -> bool {
    VOLATILE_FIELDS.contains(&field_name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prng_matches_the_typescript_sequence() {
        let mut random = SeededRandom::new(12345);
        let values = [
            random.next_value(),
            random.next_value(),
            random.next_value(),
        ];
        assert_eq!(
            values,
            [0.9797282677609473, 0.3067522644996643, 0.484205421525985]
        );
    }

    #[test]
    fn hash_uses_utf16_units() {
        let text = Wtf16::from_code_units(vec![0x61, 0xD800]);
        assert_eq!(legacy_hash(&text), 744_466_500);
    }

    #[test]
    fn execution_seed_uses_the_fingerprint_and_canonical_state() {
        let state = State::parse(
            r#"{"v":4,"phase":"day","notes":"old","applied":{},"journal":{"base":null,"entries":[]},"unknown":{"10":1,"2":2}}"#,
        )
        .unwrap();
        let id = Wtf16::from_utf8("notes-1");
        let fingerprint = Wtf16::from_utf8(
            r#"{"payload":{"notes":"new"},"rulesetVersion":"tb-bmr-snv-2026-11-24","type":"setNotes"}"#,
        );
        assert_eq!(
            canonical_state_json(&state),
            r#"{"notes":"old","phase":"day","unknown":{"2":2,"10":1},"v":4}"#
        );
        assert_eq!(execution_seed(&id, &fingerprint, &state), 3_873_025_713);
    }

    #[test]
    fn execution_seed_preserves_a_lone_surrogate_id() {
        let state = State::parse(r#"{"v":4,"phase":"day","notes":"old"}"#).unwrap();
        let id = Wtf16::from_code_units(vec![0xD800]);
        let fingerprint = Wtf16::from_utf8(
            r#"{"payload":{"notes":"new"},"rulesetVersion":"tb-bmr-snv-2026-11-24","type":"setNotes"}"#,
        );
        assert_eq!(execution_seed(&id, &fingerprint, &state), 1_173_175_013);
    }

    #[test]
    fn id_suffix_matches_ecmascript_base36() {
        for (value, expected) in [
            (864_569_151u32, "78vrnwf4"),
            (2_409_645_887u32, "k73ur9x4"),
            (2_933_970_365, "olbk9trc"),
            (3_458_294_843, "szj9sdlk"),
            (3_982_619_321, "xdqzaxfs"),
            (2_621_622_390, "lz2jkr74"),
        ] {
            assert_eq!(
                id_suffix_from(f64::from(value) / 4_294_967_296.0, 8),
                expected,
                "{value}"
            );
        }
        assert_eq!(id_suffix_from(0.0, 4), "");
        assert_eq!(id_suffix_from(0.25, 4), "9");
        assert_eq!(id_suffix_from(0.5, 4), "i");
        assert_eq!(id_suffix_from(0.75, 4), "r");
        assert_eq!(id_suffix_from(1.0 / 36.0, 4), "1");
        assert_eq!(id_suffix_from(0.1, 4), "3lll");
        assert_eq!(id_suffix_from(0.999_999_999_999_999_9, 8), "zzzzzzzz");
        let mut random = SeededRandom::new(12345);
        let suffixes: Vec<String> = (0..6)
            .map(|_| id_suffix_from(random.next_value(), 4))
            .collect();
        assert_eq!(suffixes, ["z9q7", "b1ju", "hfj3", "tg1j", "ic7w", "cibn"]);
        let mut random = SeededRandom::new(12345);
        let longer: Vec<String> = (0..6)
            .map(|_| id_suffix_from(random.next_value(), 5))
            .collect();
        assert_eq!(
            longer,
            ["z9q79", "b1ju0", "hfj36", "tg1jq", "ic7w1", "cibna"]
        );
    }
}
