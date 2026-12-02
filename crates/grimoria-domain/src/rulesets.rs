//! Historical ruleset identities and version predicates.

use grimoria_wire::{Value, Wtf16};

pub const LEGACY: &str = "tb-bmr-snv-2026-11-10";
pub const ANY_ROLE_ZERO: &str = "tb-bmr-snv-2026-11-16";
pub const REPEATED_DEMON_WAKE: &str = "tb-bmr-snv-2026-11-17";
pub const OPEN_TINKER_STEP: &str = "tb-bmr-snv-2026-11-17.1";
pub const ANY_STEP_RESURRECTS: &str = "tb-bmr-snv-2026-11-17.2";
pub const OPEN_PITHAG_STEP: &str = "tb-bmr-snv-2026-11-17.3";
pub const FREE_TEXT_INFO: &str = "tb-bmr-snv-2026-11-17.4";
pub const INFO_PAIR: &str = "tb-bmr-snv-2026-11-18";
pub const MANDATORY_SKIP: &str = "tb-bmr-snv-2026-11-19";
pub const SEAT_ORDER_SETUP: &str = "tb-bmr-snv-2026-11-20";
pub const FULL_ONE_OF_TWO: &str = "tb-bmr-snv-2026-11-20.1";
pub const FIRST_NIGHT_TINKER: &str = "tb-bmr-snv-2026-11-21";
pub const EVIL_TWIN_SHOWN: &str = "tb-bmr-snv-2026-11-21.1";
pub const DEMON_ATTACK_SOURCE: &str = "tb-bmr-snv-2026-11-23";
pub const STEP_CHOICE_LOG: &str = "tb-bmr-snv-2026-11-24";
/// The first ruleset that persists the resolved script definition on a new
/// game or a script change. Older journals keep their canonical bytes.
pub const FROZEN_DEFINITION: &str = "tb-bmr-snv-2026-12-02";

pub const ALL: [&str; 16] = [
    LEGACY,
    ANY_ROLE_ZERO,
    REPEATED_DEMON_WAKE,
    OPEN_TINKER_STEP,
    ANY_STEP_RESURRECTS,
    OPEN_PITHAG_STEP,
    FREE_TEXT_INFO,
    INFO_PAIR,
    MANDATORY_SKIP,
    SEAT_ORDER_SETUP,
    FULL_ONE_OF_TWO,
    FIRST_NIGHT_TINKER,
    EVIL_TWIN_SHOWN,
    DEMON_ATTACK_SOURCE,
    STEP_CHOICE_LOG,
    FROZEN_DEFINITION,
];

/// The current ruleset identity recorded by resolved script definitions.
pub const CURRENT: &str = STEP_CHOICE_LOG;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RulesetVersion {
    index: usize,
}

impl RulesetVersion {
    pub fn parse(text: &str) -> Option<Self> {
        ALL.iter()
            .position(|version| *version == text)
            .map(|index| Self { index })
    }

    pub fn as_str(self) -> &'static str {
        ALL[self.index]
    }
}

pub fn answers_zero_for_any_role(version: RulesetVersion) -> bool {
    version.index <= 1
}

pub fn repeats_demon_wake(version: RulesetVersion) -> bool {
    version.index <= 2
}

pub fn marks_any_death_on_tinker_step(version: RulesetVersion) -> bool {
    version.index <= 3
}

pub fn marks_pithag_deaths_on_any_step(version: RulesetVersion) -> bool {
    version.index <= 5
}

pub fn resurrects_on_any_step(version: RulesetVersion) -> bool {
    version.index <= 4
}

pub fn requires_info_pair(version: RulesetVersion) -> bool {
    version.index >= 7
}

pub fn rejects_mandatory_skip(version: RulesetVersion) -> bool {
    version.index >= 8
}

pub fn restricts_seat_order(version: RulesetVersion) -> bool {
    version.index >= 9
}

pub fn builds_first_night_tinker(version: RulesetVersion) -> bool {
    version.index >= 11
}

pub fn validates_one_of_two_answer(version: RulesetVersion) -> bool {
    version.index >= 10
}

pub fn records_evil_twin_shown(version: RulesetVersion) -> bool {
    version.index >= 12
}

pub fn records_attack_source(version: RulesetVersion) -> bool {
    version.index >= 7
}

pub fn records_demon_attack_source(version: RulesetVersion) -> bool {
    version.index >= 13
}

pub fn records_step_choice(version: RulesetVersion) -> bool {
    version.index >= 14
}

pub fn freezes_script_definition(version: RulesetVersion) -> bool {
    version.index >= 15
}

/// From the frozen-definition ruleset on, an in-play Philosopher choice keeps
/// the drunk alive while the source lives and is unimpaired.
pub fn keeps_philosopher_drunk(version: RulesetVersion) -> bool {
    version.index >= 15
}

/// From the frozen-definition ruleset on, the Vigormortis completion requires
/// the Storyteller to pick one of the two Townsfolk neighbours.
pub fn chooses_vigormortis_poison(version: RulesetVersion) -> bool {
    version.index >= 15
}

/// From the frozen-definition ruleset on, an impaired Cerenovus records the
/// failed-ability warning instead of silently finishing.
pub fn warns_impaired_cerenovus(version: RulesetVersion) -> bool {
    version.index >= 15
}

/// From the frozen-definition ruleset on, a created first-night "start
/// knowing" character wakes at the point of creation (INFO-006).
pub fn requeues_created_first_night(version: RulesetVersion) -> bool {
    version.index >= 15
}

pub fn predicates_value(version: RulesetVersion) -> Value {
    let boolean = |value: bool| Value::Bool(value);
    Value::Object(vec![
        (
            key("version"),
            Value::String(Wtf16::from_utf8(version.as_str())),
        ),
        (
            key("answersZeroForAnyRole"),
            boolean(answers_zero_for_any_role(version)),
        ),
        (
            key("requiresInfoPair"),
            boolean(requires_info_pair(version)),
        ),
        (
            key("recordsAttackSource"),
            boolean(records_attack_source(version)),
        ),
        (
            key("recordsDemonAttackSource"),
            boolean(records_demon_attack_source(version)),
        ),
        (
            key("recordsStepChoice"),
            boolean(records_step_choice(version)),
        ),
        (
            key("repeatsDemonWake"),
            boolean(repeats_demon_wake(version)),
        ),
        (
            key("marksAnyDeathOnTinkerStep"),
            boolean(marks_any_death_on_tinker_step(version)),
        ),
        (
            key("marksPithagDeathsOnAnyStep"),
            boolean(marks_pithag_deaths_on_any_step(version)),
        ),
        (
            key("resurrectsOnAnyStep"),
            boolean(resurrects_on_any_step(version)),
        ),
        (
            key("rejectsMandatorySkip"),
            boolean(rejects_mandatory_skip(version)),
        ),
        (
            key("restrictsSeatOrder"),
            boolean(restricts_seat_order(version)),
        ),
        (
            key("buildsFirstNightTinker"),
            boolean(builds_first_night_tinker(version)),
        ),
        (
            key("validatesOneOfTwoAnswer"),
            boolean(validates_one_of_two_answer(version)),
        ),
        (
            key("recordsEvilTwinShown"),
            boolean(records_evil_twin_shown(version)),
        ),
    ])
}

fn key(text: &str) -> Wtf16 {
    Wtf16::from_utf8(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_runtime_version_is_pinned_once() {
        assert_eq!(ALL.len(), 16);
        for (index, version) in ALL.iter().enumerate() {
            let parsed = RulesetVersion::parse(version).unwrap();
            assert_eq!(parsed.index, index);
            assert_eq!(parsed.as_str(), *version);
        }
    }

    #[test]
    fn legacy_thresholds_match_the_oracle() {
        let legacy = RulesetVersion::parse(LEGACY).unwrap();
        let current = RulesetVersion::parse(STEP_CHOICE_LOG).unwrap();
        assert!(answers_zero_for_any_role(legacy));
        assert!(!answers_zero_for_any_role(current));
        assert!(repeats_demon_wake(legacy));
        assert!(!repeats_demon_wake(
            RulesetVersion::parse(OPEN_TINKER_STEP).unwrap()
        ));
        assert!(marks_pithag_deaths_on_any_step(
            RulesetVersion::parse(OPEN_PITHAG_STEP).unwrap()
        ));
        assert!(!marks_pithag_deaths_on_any_step(
            RulesetVersion::parse(FREE_TEXT_INFO).unwrap()
        ));
        assert!(restricts_seat_order(current));
        assert!(validates_one_of_two_answer(current));
        assert!(records_evil_twin_shown(current));
        assert!(records_step_choice(current));
    }

    #[test]
    fn the_current_version_is_the_last_identity() {
        assert_eq!(
            RulesetVersion::parse(FROZEN_DEFINITION).unwrap().index,
            ALL.len() - 1
        );
        assert!(freezes_script_definition(
            RulesetVersion::parse(FROZEN_DEFINITION).unwrap()
        ));
        assert!(!freezes_script_definition(
            RulesetVersion::parse(STEP_CHOICE_LOG).unwrap()
        ));
        assert!(ruleset_before_seat_order_is_restricted());
    }

    fn ruleset_before_seat_order_is_restricted() -> bool {
        !restricts_seat_order(RulesetVersion::parse(INFO_PAIR).unwrap())
    }
}
