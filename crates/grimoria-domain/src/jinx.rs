//! Versioned official jinx registry.
//!
//! The snapshot in `docs/official/jinxes.json` is the evidence source. Every
//! pair in it is visible to a script lookup; a pair without a registered
//! behavior is explicitly `unsupported`, never a panic.

use std::sync::LazyLock;

use grimoria_wire::Value;

use crate::registry::Support;

/// The committed official jinx snapshot.
const SNAPSHOT: &str = include_str!("../../../docs/official/jinxes.json");

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct JinxPair {
    pub first: String,
    pub second: String,
    pub reason: String,
}

impl JinxPair {
    pub fn key(&self) -> String {
        let mut roles = [self.first.as_str(), self.second.as_str()];
        roles.sort_unstable();
        format!("{}+{}", roles[0], roles[1])
    }
}

#[derive(Clone, Copy, Debug)]
pub struct JinxBehavior {
    pub first: &'static str,
    pub second: &'static str,
    pub status: Support,
    pub reason: &'static str,
    pub test: &'static str,
}

/// Registered behaviors. A pair absent here is `unsupported`.
pub const BEHAVIORS: &[JinxBehavior] = &[
    JinxBehavior {
        first: "chambermaid",
        second: "mathematician",
        status: Support::Verified,
        reason: "The Chambermaid counts the whole night wake set, including the later Mathematician.",
        test: "JINX-CHAMBERMAID-01",
    },
    JinxBehavior {
        first: "drunk",
        second: "mathematician",
        status: Support::Verified,
        reason: "A Drunk's false information or failed ability writes the abnormality the Mathematician counts.",
        test: "JINX-DRUNK-01..10",
    },
    JinxBehavior {
        first: "fanggu",
        second: "scarletwoman",
        status: Support::Verified,
        reason: "The Fang Gu possession leaves the Scarlet Woman a Minion; a second living Demon blocks inheritance.",
        test: "JINX-FANGGU-02",
    },
    JinxBehavior {
        first: "goon",
        second: "pithag",
        status: Support::Verified,
        reason: "A Goon the Pit-Hag creates from an evil player cannot turn good through its own ability.",
        test: "JINX-GOON-01",
    },
    JinxBehavior {
        first: "lunatic",
        second: "mathematician",
        status: Support::Verified,
        reason: "The Mathematician gains one abnormality when the Lunatic's chosen set differs from the acting Demon's.",
        test: "JINX-LUNATIC-01..09",
    },
    JinxBehavior {
        first: "mastermind",
        second: "vigormortis",
        status: Support::Verified,
        reason: "A Mastermind killed by the Vigormortis keeps its ability after the Vigormortis dies.",
        test: "JINX-MASTERMIND-01",
    },
    JinxBehavior {
        first: "recluse",
        second: "sage",
        status: Support::Verified,
        reason: "A Recluse pair is legal for the Sage and records the implied Demon registration.",
        test: "JINX-SAGE-01,02,06",
    },
];

fn sorted_key(first: &str, second: &str) -> String {
    let mut roles = [first, second];
    roles.sort_unstable();
    format!("{}+{}", roles[0], roles[1])
}

fn parse_snapshot() -> Vec<JinxPair> {
    let Ok(root) = Value::parse(SNAPSHOT) else {
        return Vec::new();
    };
    let Value::Object(root) = root else {
        return Vec::new();
    };
    let jinxes = root
        .iter()
        .find(|(key, _)| key.to_utf8().ok().as_deref() == Some("jinxes"))
        .map(|(_, value)| value);
    let Some(Value::Array(entries)) = jinxes else {
        return Vec::new();
    };
    let mut pairs = Vec::new();
    for entry in entries {
        let Value::Object(fields) = entry else {
            continue;
        };
        let field = |name: &str| {
            fields
                .iter()
                .find(|(key, _)| key.to_utf8().ok().as_deref() == Some(name))
                .map(|(_, value)| value)
        };
        let first = match field("id") {
            Some(Value::String(text)) => match text.to_utf8() {
                Ok(text) => text,
                Err(_) => continue,
            },
            _ => continue,
        };
        let Some(Value::Array(links)) = field("jinx") else {
            continue;
        };
        for link in links {
            let Value::Object(link_fields) = link else {
                continue;
            };
            let link_field = |name: &str| {
                link_fields
                    .iter()
                    .find(|(key, _)| key.to_utf8().ok().as_deref() == Some(name))
                    .map(|(_, value)| value)
            };
            let second = match link_field("id") {
                Some(Value::String(text)) => match text.to_utf8() {
                    Ok(text) => text,
                    Err(_) => continue,
                },
                _ => continue,
            };
            let reason = match link_field("reason") {
                Some(Value::String(text)) => text.to_utf8().unwrap_or_default(),
                _ => String::new(),
            };
            pairs.push(JinxPair {
                first: first.clone(),
                second,
                reason,
            });
        }
    }
    pairs
}

static PAIRS: LazyLock<Vec<JinxPair>> = LazyLock::new(parse_snapshot);

pub fn pairs() -> &'static [JinxPair] {
    &PAIRS
}

pub fn jinx_for(first: &str, second: &str) -> Option<&'static JinxPair> {
    let key = sorted_key(first, second);
    PAIRS.iter().find(|pair| pair.key() == key)
}

pub fn behavior(first: &str, second: &str) -> Option<&'static JinxBehavior> {
    let key = sorted_key(first, second);
    BEHAVIORS
        .iter()
        .find(|entry| sorted_key(entry.first, entry.second) == key)
}

/// The interaction status for a pair: its registered behavior, or unsupported.
pub fn status(first: &str, second: &str) -> Option<Support> {
    jinx_for(first, second).map(|_| {
        behavior(first, second)
            .map(|entry| entry.status)
            .unwrap_or(Support::Unsupported)
    })
}

/// Every snapshot pair whose two roles are in the pool.
pub fn script_jinxes(roles: &[String]) -> Vec<&'static JinxPair> {
    PAIRS
        .iter()
        .filter(|pair| {
            roles.iter().any(|role| role == &pair.first)
                && roles.iter().any(|role| role == &pair.second)
        })
        .collect()
}

/// The weakest interaction status across the pool; `None` when no pair applies.
pub fn script_status(roles: &[String]) -> Option<Support> {
    script_jinxes(roles)
        .into_iter()
        .map(|pair| status(&pair.first, &pair.second).unwrap_or(Support::Unsupported))
        .min()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_snapshot_pairs_are_complete_and_versioned() {
        assert_eq!(pairs().len(), 131);
        assert!(pairs().iter().all(|pair| !pair.reason.is_empty()));
        assert!(status("imp", "poisoner").is_none());
    }

    #[test]
    fn every_registered_behavior_is_in_the_snapshot() {
        for entry in BEHAVIORS {
            assert!(
                jinx_for(entry.first, entry.second).is_some(),
                "{}",
                entry.first
            );
            assert_eq!(status(entry.first, entry.second), Some(entry.status));
        }
    }

    #[test]
    fn an_unregistered_snapshot_pair_is_explicitly_unsupported() {
        let pair = pairs()
            .iter()
            .find(|pair| {
                sorted_key(&pair.first, &pair.second) != sorted_key("recluse", "sage")
                    && behavior(&pair.first, &pair.second).is_none()
            })
            .expect("an unregistered snapshot pair");
        assert_eq!(
            status(&pair.first, &pair.second),
            Some(Support::Unsupported)
        );
    }

    #[test]
    fn a_script_sees_every_applicable_pair() {
        let roles = vec!["alchemist".to_string(), "spy".to_string()];
        let pairs = script_jinxes(&roles);
        assert!(pairs.iter().any(|pair| {
            sorted_key(&pair.first, &pair.second) == sorted_key("alchemist", "spy")
        }));
        assert_eq!(script_status(&roles), Some(Support::Unsupported));
    }
}
