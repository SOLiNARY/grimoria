use grimoria_domain::registry::Support;
use grimoria_domain::rulesets;
use grimoria_domain::script::{
    ResolvedRole, ResolvedScriptDefinition, RoleState, ScriptDefinition, parse_script,
    resolve_script, role_state,
};
use grimoria_wire::Value;

fn script(roles: &[&str]) -> ScriptDefinition {
    let list = roles
        .iter()
        .map(|role| format!("\"{role}\""))
        .collect::<Vec<_>>()
        .join(",");
    let text = format!(r#"{{"id":"freeze","name":"Freeze","edition":"custom","roles":[{list}]}}"#);
    parse_script(&Value::parse(&text).unwrap()).unwrap()
}

fn role<'a>(definition: &'a ResolvedScriptDefinition, id: &str) -> &'a ResolvedRole {
    definition
        .roles
        .iter()
        .find(|role| role.id == id)
        .unwrap_or_else(|| panic!("missing role {id}"))
}

fn field<'a>(value: &'a Value, name: &str) -> &'a Value {
    let Value::Object(entries) = value else {
        panic!("expected an object");
    };
    entries
        .iter()
        .find(|(key, _)| key.to_utf8().ok().as_deref() == Some(name))
        .map(|(_, value)| value)
        .unwrap_or_else(|| panic!("missing field {name}"))
}

fn keys(value: &Value) -> Vec<String> {
    let Value::Object(entries) = value else {
        panic!("expected an object");
    };
    entries
        .iter()
        .map(|(key, _)| key.to_utf8().unwrap())
        .collect()
}

#[test]
fn resolved_roles_keep_their_metadata_and_revision() {
    let definition = script(&["washerwoman", "imp", "poisoner"]);
    let resolved = resolve_script(&definition);
    let repeated = resolve_script(&definition);

    assert_eq!(resolved.revision, repeated.revision);
    assert_eq!(resolved.to_value(), repeated.to_value());
    assert_eq!(resolved.ruleset_revision, rulesets::CURRENT);

    for id in ["washerwoman", "imp", "poisoner"] {
        let record = grimoria_domain::registry::character(id).unwrap();
        let resolved_role = role(&resolved, id);
        assert_eq!(resolved_role.oldid, record.oldid);
        assert_eq!(resolved_role.team, record.team);
        assert_eq!(resolved_role.edition, record.edition);
        assert_eq!(resolved_role.first_night, record.first_night);
        assert_eq!(resolved_role.other_night, record.other_night);
        assert_eq!(resolved_role.setup, record.setup);
        assert_eq!(resolved_role.support, record.support);
        assert!(!resolved_role.oldid.is_empty());
    }
    assert_eq!(role(&resolved, "imp").support, Support::Verified);
}

#[test]
fn a_known_unregistered_role_resolves_as_unsupported() {
    assert_eq!(role_state("imp"), RoleState::Registered);
    assert_eq!(role_state("alchemist"), RoleState::KnownUnregistered);
    assert_eq!(role_state("not-a-role"), RoleState::Unknown);

    let resolved = resolve_script(&script(&["imp", "alchemist"]));
    let alchemist = role(&resolved, "alchemist");
    assert_eq!(alchemist.support, Support::Unsupported);
    assert!(alchemist.oldid.is_empty());

    let unknown = ScriptDefinition {
        id: "freeze".to_string(),
        name: "Freeze".to_string(),
        edition: "custom".to_string(),
        source: String::new(),
        author: String::new(),
        manual_only: false,
        ruleset_revision: None,
        roles: vec!["not-a-role".to_string()],
    };
    let resolved = resolve_script(&unknown);
    assert_eq!(resolved.roles[0].support, Support::Unsupported);
    assert!(resolved.roles[0].oldid.is_empty());
}

#[test]
fn to_value_has_the_canonical_field_order() {
    let resolved = resolve_script(&script(&["washerwoman", "imp"]));
    let value = resolved.to_value();

    assert_eq!(
        keys(&value),
        [
            "id",
            "name",
            "edition",
            "rulesetRevision",
            "registryRevision",
            "revision",
            "roles"
        ]
    );
    assert_eq!(
        field(&value, "rulesetRevision"),
        &Value::String(grimoria_wire::Wtf16::from_utf8(rulesets::CURRENT))
    );
    let revision = match field(&value, "revision") {
        Value::String(text) => text.to_utf8().unwrap(),
        other => panic!("revision must be a string, got {other:?}"),
    };
    assert_eq!(revision.parse::<u64>().unwrap(), resolved.revision);

    let Value::Array(roles) = field(&value, "roles") else {
        panic!("roles must be an array");
    };
    assert_eq!(roles.len(), 2);
    for role in roles {
        assert_eq!(
            keys(role),
            [
                "id",
                "team",
                "edition",
                "oldid",
                "firstNight",
                "otherNight",
                "setup",
                "support"
            ]
        );
    }
}
