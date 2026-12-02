//! The AL VS AL 2.3 script (issue #481) through the public script APIs.

use grimoria_domain::jinx;
use grimoria_domain::registry::Support;
use grimoria_domain::script::{RoleState, compatibility, parse_script, role_state};
use grimoria_wire::Value;

const ROLES: &[&str] = &[
    "librarian",
    "investigator",
    "chef",
    "empath",
    "dreamer",
    "savant",
    "seamstress",
    "sweetheart",
    "barber",
    "recluse",
    "drunk",
    "poisoner",
    "spy",
    "baron",
];

/// Official carousel characters the Rust registry has no record for.
const UNREGISTERED: &[&str] = &[
    "bountyhunter",
    "general",
    "balloonist",
    "alsaahir",
    "fisherman",
    "banshee",
    "plaguedoctor",
    "harpy",
    "marionette",
    "alhadikhia",
];

fn all_roles() -> Vec<&'static str> {
    ROLES.iter().chain(UNREGISTERED).copied().collect()
}

fn script(roles: &[&str]) -> String {
    let list = roles
        .iter()
        .map(|role| format!("\"{role}\""))
        .collect::<Vec<_>>()
        .join(",");
    format!(
        r#"{{"id":"al-vs-al","name":"AL VS AL","edition":"custom","author":"Al","manualOnly":true,"roles":[{list}]}}"#
    )
}

fn parse(roles: &[&str]) -> Result<grimoria_domain::script::ScriptDefinition, String> {
    parse_script(&Value::parse(&script(roles)).expect("valid script json"))
        .map_err(|error| error.code.to_string())
}

#[test]
fn the_al_vs_al_roles_parse_as_a_custom_script() {
    let definition = parse(&all_roles()).expect("the role list parses");
    assert_eq!(definition.edition, "custom");
    assert_eq!(definition.roles, all_roles());
    assert_eq!(definition.roles.len(), 24);
    assert!(definition.manual_only);
}

#[test]
fn the_verdict_is_unsupported_with_the_ten_unregistered_roles_visible() {
    let definition = parse(&all_roles()).expect("the role list parses");
    let verdict = compatibility(&definition);

    assert_eq!(verdict.level, Support::Unsupported);
    assert!(!verdict.automatic);
    assert_eq!(verdict.unknown, UNREGISTERED);
    // librarian, investigator, recluse, drunk, poisoner, spy, baron, dreamer,
    // savant, seamstress, sweetheart, barber.
    assert_eq!(verdict.verified, 12);
    // chef, empath.
    assert_eq!(verdict.storyteller, 2);
    // the ten carousel roles.
    assert_eq!(verdict.unsupported, 10);
}

#[test]
fn the_carousel_characters_are_known_unregistered_not_unknown() {
    for role in UNREGISTERED {
        assert_eq!(
            role_state(role),
            RoleState::KnownUnregistered,
            "{role} should be a known official character"
        );
    }
    for role in ROLES {
        assert_eq!(
            role_state(role),
            RoleState::Registered,
            "{role} is registered"
        );
    }
    assert_eq!(role_state("notarole"), RoleState::Unknown);
}

#[test]
fn the_official_jinx_pairs_among_the_roles_are_visible() {
    let definition = parse(&all_roles()).expect("the role list parses");
    let pairs = jinx::script_jinxes(&definition.roles);
    assert!(!pairs.is_empty(), "the script has official jinx pairs");

    let mut keys: Vec<String> = pairs.iter().map(|pair| pair.key()).collect();
    keys.sort_unstable();
    for expected in [
        "balloonist+marionette",
        "baron+plaguedoctor",
        "marionette+plaguedoctor",
        "plaguedoctor+spy",
    ] {
        assert!(keys.iter().any(|key| key == expected), "missing {expected}");
    }

    for pair in &pairs {
        assert_eq!(
            jinx::status(&pair.first, &pair.second),
            Some(Support::Unsupported),
            "{} has no registered behavior yet",
            pair.key()
        );
    }
}

#[test]
fn an_unknown_role_rejects_with_the_unknown_code() {
    let mut roles = all_roles();
    roles.push("notarole");
    assert_eq!(parse(&roles).unwrap_err(), "error.unknown");
}

#[test]
fn a_duplicate_role_is_deduped() {
    let mut roles = all_roles();
    roles.push("chef");
    let definition = parse(&roles).expect("a duplicate is not an error");
    assert_eq!(definition.roles, all_roles());
    assert_eq!(
        definition
            .roles
            .iter()
            .filter(|role| *role == "chef")
            .count(),
        1
    );
}
