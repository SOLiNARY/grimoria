//! Script definitions, compatibility verdicts and role resolution.

use grimoria_wire::{Value, Wtf16};

use crate::jinx::{self, JinxPair};
use crate::registry::{self, Registry, Support};
use crate::rulesets;

#[derive(Clone, Debug)]
pub struct ScriptError {
    pub code: &'static str,
    pub message: String,
}

#[derive(Clone, Debug)]
pub struct ScriptDefinition {
    pub id: String,
    pub name: String,
    pub edition: String,
    pub source: String,
    pub author: String,
    pub manual_only: bool,
    pub ruleset_revision: Option<String>,
    pub roles: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RoleState {
    Registered,
    KnownUnregistered,
    Unknown,
}

pub fn role_state(id: &str) -> RoleState {
    role_state_with(&registry::GLOBAL, id)
}

pub fn role_state_with(registry: &Registry<'_>, id: &str) -> RoleState {
    match registry.lookup(id) {
        Some(Ok(_)) => RoleState::Registered,
        Some(Err(())) => RoleState::KnownUnregistered,
        None => RoleState::Unknown,
    }
}

fn text(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(text)) => text.to_utf8().ok(),
        _ => None,
    }
}

fn field<'a>(entries: &'a [(grimoria_wire::Wtf16, Value)], name: &str) -> Option<&'a Value> {
    entries
        .iter()
        .find(|(key, _)| key.to_utf8().ok().as_deref() == Some(name))
        .map(|(_, value)| value)
}

/// Parses a script definition. Unknown role ids reject; known official
/// characters without a registry record are accepted and stay unsupported.
pub fn parse_script(value: &Value) -> Result<ScriptDefinition, ScriptError> {
    parse_script_with(&registry::GLOBAL, value)
}

pub fn parse_script_with(
    registry: &Registry<'_>,
    value: &Value,
) -> Result<ScriptDefinition, ScriptError> {
    let Value::Object(entries) = value else {
        return Err(ScriptError {
            code: "error.script",
            message: "The script must be an object.".to_string(),
        });
    };
    let id = text(field(entries, "id")).ok_or_else(|| ScriptError {
        code: "error.script",
        message: "The script needs a stable id.".to_string(),
    })?;
    if id.trim().is_empty() || id.len() > 120 {
        return Err(ScriptError {
            code: "error.script",
            message: "The script id is invalid.".to_string(),
        });
    }
    let name = text(field(entries, "name")).unwrap_or_else(|| id.clone());
    let edition = text(field(entries, "edition")).unwrap_or_else(|| "custom".to_string());
    if !matches!(edition.as_str(), "tb" | "bmr" | "snv" | "custom") {
        return Err(ScriptError {
            code: "error.script",
            message: format!("Unknown script edition: {edition}"),
        });
    }
    let Some(Value::Array(role_values)) = field(entries, "roles") else {
        return Err(ScriptError {
            code: "error.roles",
            message: "The script needs a role list.".to_string(),
        });
    };
    let mut roles = Vec::with_capacity(role_values.len());
    for role in role_values {
        let Some(role_id) = text(Some(role)) else {
            return Err(ScriptError {
                code: "error.roles",
                message: "Script roles must be strings.".to_string(),
            });
        };
        match role_state_with(registry, &role_id) {
            RoleState::Unknown => {
                return Err(ScriptError {
                    code: "error.unknown",
                    message: format!("Unknown role: {role_id}"),
                });
            }
            RoleState::Registered | RoleState::KnownUnregistered => {
                if !roles.contains(&role_id) {
                    roles.push(role_id);
                }
            }
        }
    }
    Ok(ScriptDefinition {
        id,
        name,
        edition,
        source: text(field(entries, "source")).unwrap_or_default(),
        author: text(field(entries, "author")).unwrap_or_default(),
        manual_only: matches!(field(entries, "manualOnly"), Some(Value::Bool(true))),
        ruleset_revision: text(field(entries, "rulesetRevision")),
        roles,
    })
}

impl ScriptDefinition {
    /// The normalized state shape; unknown fields are not preserved.
    pub fn to_value(&self) -> Value {
        let mut fields = vec![
            (
                grimoria_wire::Wtf16::from_utf8("id"),
                Value::String(grimoria_wire::Wtf16::from_utf8(&self.id)),
            ),
            (
                grimoria_wire::Wtf16::from_utf8("name"),
                Value::String(grimoria_wire::Wtf16::from_utf8(&self.name)),
            ),
            (
                grimoria_wire::Wtf16::from_utf8("edition"),
                Value::String(grimoria_wire::Wtf16::from_utf8(&self.edition)),
            ),
            (
                grimoria_wire::Wtf16::from_utf8("roles"),
                Value::Array(
                    self.roles
                        .iter()
                        .map(|role| Value::String(grimoria_wire::Wtf16::from_utf8(role)))
                        .collect(),
                ),
            ),
        ];
        fields.push((
            grimoria_wire::Wtf16::from_utf8("source"),
            Value::String(grimoria_wire::Wtf16::from_utf8(&self.source)),
        ));
        fields.push((
            grimoria_wire::Wtf16::from_utf8("author"),
            Value::String(grimoria_wire::Wtf16::from_utf8(&self.author)),
        ));
        fields.push((
            grimoria_wire::Wtf16::from_utf8("manualOnly"),
            Value::Bool(self.manual_only),
        ));
        if let Some(revision) = &self.ruleset_revision {
            fields.push((
                grimoria_wire::Wtf16::from_utf8("rulesetRevision"),
                Value::String(grimoria_wire::Wtf16::from_utf8(revision)),
            ));
        }
        Value::Object(fields)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Compatibility {
    pub level: Support,
    pub automatic: bool,
    pub verified: usize,
    pub storyteller: usize,
    pub unsupported: usize,
    pub unknown: Vec<String>,
    pub jinxes: Vec<&'static JinxPair>,
}

/// The verdict from the weakest role and interaction. `manualOnly` is a script
/// flag and does not change the level.
pub fn compatibility(script: &ScriptDefinition) -> Compatibility {
    compatibility_with(&registry::GLOBAL, script)
}

pub fn compatibility_with(registry: &Registry<'_>, script: &ScriptDefinition) -> Compatibility {
    let mut level = Support::Verified;
    let mut verified = 0;
    let mut storyteller = 0;
    let mut unsupported = 0;
    let mut unknown = Vec::new();
    for role in &script.roles {
        let support = match role_state_with(registry, role) {
            RoleState::Registered => registry.support_of(role).unwrap_or(Support::Unsupported),
            RoleState::KnownUnregistered => {
                unknown.push(role.clone());
                Support::Unsupported
            }
            RoleState::Unknown => {
                unknown.push(role.clone());
                Support::Unsupported
            }
        };
        match support {
            Support::Verified => verified += 1,
            Support::Storyteller => storyteller += 1,
            Support::Unsupported => unsupported += 1,
        }
        level = level.min(support);
    }
    let jinxes = jinx::script_jinxes(&script.roles);
    if let Some(interaction) = jinx::script_status(&script.roles) {
        level = level.min(interaction);
    }
    Compatibility {
        level,
        automatic: !script.manual_only && level != Support::Unsupported,
        verified,
        storyteller,
        unsupported,
        unknown,
        jinxes,
    }
}

/// A role resolved against the registry. Live tables are not consulted again.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolvedRole {
    pub id: String,
    pub team: crate::registry::Team,
    pub edition: crate::registry::Edition,
    pub oldid: String,
    pub first_night: Option<u32>,
    pub other_night: Option<u32>,
    pub setup: bool,
    pub support: crate::registry::Support,
}

/// The frozen resolved script definition for a game. Persisting it in the save lands with the S0 persistence slice.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolvedScriptDefinition {
    pub id: String,
    pub name: String,
    pub edition: String,
    pub ruleset_revision: String,
    pub registry_revision: String,
    pub roles: Vec<ResolvedRole>,
    pub revision: u64,
}

pub fn resolve_script(script: &ScriptDefinition) -> ResolvedScriptDefinition {
    resolve_script_with(script, rulesets::CURRENT)
}

pub fn resolve_script_with(script: &ScriptDefinition, version: &str) -> ResolvedScriptDefinition {
    let mut definition = ResolvedScriptDefinition {
        id: script.id.clone(),
        name: script.name.clone(),
        edition: script.edition.clone(),
        ruleset_revision: version.to_string(),
        registry_revision: registry::revision().to_string(),
        roles: script
            .roles
            .iter()
            .map(String::as_str)
            .map(resolved_role)
            .collect(),
        revision: 0,
    };
    definition.revision = revision_of(&Value::Object(definition.body()));
    definition
}

fn resolved_role(id: &str) -> ResolvedRole {
    match registry::lookup(id) {
        Some(Ok(record)) => ResolvedRole {
            id: id.to_string(),
            team: record.team,
            edition: record.edition,
            oldid: record.oldid.to_string(),
            first_night: record.first_night,
            other_night: record.other_night,
            setup: record.setup,
            support: record.support,
        },
        _ => {
            let official = registry::official()
                .iter()
                .find(|character| character.id == id);
            ResolvedRole {
                id: id.to_string(),
                team: official
                    .and_then(|character| character.team)
                    .unwrap_or(registry::Team::Townsfolk),
                edition: official
                    .and_then(|character| character.edition)
                    .unwrap_or(registry::Edition::Carousel),
                oldid: String::new(),
                first_night: None,
                other_night: None,
                setup: official.is_some_and(|character| character.setup),
                support: Support::Unsupported,
            }
        }
    }
}

/// FNV-1a 64 over the canonical wire bytes.
pub fn revision_of(value: &Value) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for byte in value.to_wire().as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn key(name: &str) -> grimoria_wire::Wtf16 {
    grimoria_wire::Wtf16::from_utf8(name)
}

fn text_value(text: &str) -> Value {
    Value::String(grimoria_wire::Wtf16::from_utf8(text))
}

fn night_value(position: Option<u32>) -> Value {
    match position {
        Some(position) => Value::Number(f64::from(position)),
        None => Value::Null,
    }
}

impl ResolvedRole {
    fn to_value(&self) -> Value {
        Value::Object(vec![
            (key("id"), text_value(&self.id)),
            (key("team"), text_value(self.team.as_str())),
            (key("edition"), text_value(self.edition.as_str())),
            (key("oldid"), text_value(&self.oldid)),
            (key("firstNight"), night_value(self.first_night)),
            (key("otherNight"), night_value(self.other_night)),
            (key("setup"), Value::Bool(self.setup)),
            (key("support"), text_value(self.support.as_str())),
        ])
    }
}

impl ResolvedScriptDefinition {
    /// The canonical shape without the revision, which is its own hash.
    fn body(&self) -> Vec<(grimoria_wire::Wtf16, Value)> {
        vec![
            (key("id"), text_value(&self.id)),
            (key("name"), text_value(&self.name)),
            (key("edition"), text_value(&self.edition)),
            (key("rulesetRevision"), text_value(&self.ruleset_revision)),
            (key("registryRevision"), text_value(&self.registry_revision)),
            (
                key("roles"),
                Value::Array(self.roles.iter().map(ResolvedRole::to_value).collect()),
            ),
        ]
    }

    pub fn to_value(&self) -> Value {
        let mut entries = self.body();
        // A decimal string keeps the full 64-bit hash exact; wire numbers are
        // doubles.
        entries.insert(5, (key("revision"), text_value(&self.revision.to_string())));
        Value::Object(entries)
    }
}

impl ResolvedRole {
    fn from_value(value: &Value) -> Result<Self, ScriptError> {
        let Value::Object(entries) = value else {
            return Err(frozen_error("a frozen role must be an object."));
        };
        reject_unknown(
            entries,
            &[
                "id",
                "team",
                "edition",
                "oldid",
                "firstNight",
                "otherNight",
                "setup",
                "support",
            ],
            "role",
        )?;
        let id =
            text(field(entries, "id")).ok_or_else(|| frozen_error("a frozen role needs an id."))?;
        if id.is_empty() {
            return Err(frozen_error("a frozen role id is empty."));
        }
        let team = text(field(entries, "team"))
            .and_then(|value| registry::Team::parse(&value))
            .ok_or_else(|| frozen_error("a frozen role has an invalid team."))?;
        let edition = text(field(entries, "edition"))
            .and_then(|value| registry::Edition::parse(&value))
            .ok_or_else(|| frozen_error("a frozen role has an invalid edition."))?;
        let oldid = text(field(entries, "oldid"))
            .ok_or_else(|| frozen_error("a frozen role needs an oldid."))?;
        if !oldid.is_empty()
            && !(oldid.starts_with('r')
                && oldid[1..]
                    .chars()
                    .all(|character| character.is_ascii_digit()))
        {
            return Err(frozen_error("a frozen role oldid is invalid."));
        }
        let first_night = position(field(entries, "firstNight"))?;
        let other_night = position(field(entries, "otherNight"))?;
        let setup = match field(entries, "setup") {
            Some(Value::Bool(value)) => *value,
            _ => return Err(frozen_error("a frozen role setup flag must be a boolean.")),
        };
        let support = match text(field(entries, "support")).as_deref() {
            Some("verified") => registry::Support::Verified,
            Some("requires-storyteller-choice") => registry::Support::Storyteller,
            Some("unsupported") => registry::Support::Unsupported,
            _ => return Err(frozen_error("a frozen role support is invalid.")),
        };
        Ok(Self {
            id,
            team,
            edition,
            oldid,
            first_night,
            other_night,
            setup,
            support,
        })
    }
}

fn frozen_error(message: &str) -> ScriptError {
    ScriptError {
        code: "error.script",
        message: message.to_string(),
    }
}

fn position(value: Option<&Value>) -> Result<Option<u32>, ScriptError> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(number))
            if number.fract() == 0.0 && *number >= 0.0 && *number <= f64::from(u32::MAX) =>
        {
            Ok(Some(*number as u32))
        }
        _ => Err(frozen_error(
            "a frozen role night position must be a non-negative integer or null.",
        )),
    }
}

fn reject_unknown(
    entries: &[(Wtf16, Value)],
    allowed: &[&str],
    what: &str,
) -> Result<(), ScriptError> {
    for (key, _) in entries {
        let name = key.to_utf8().unwrap_or_default();
        if !allowed.iter().any(|candidate| *candidate == name) {
            return Err(frozen_error(&format!(
                "the frozen {what} has an unknown field: {name}"
            )));
        }
    }
    Ok(())
}

impl ResolvedScriptDefinition {
    /// Parses and validates a persisted definition. A malformed or
    /// inconsistent definition rejects; it never falls back to live metadata.
    pub fn from_value(value: &Value) -> Result<Self, ScriptError> {
        let Value::Object(entries) = value else {
            return Err(frozen_error("the frozen definition must be an object."));
        };
        reject_unknown(
            entries,
            &[
                "id",
                "name",
                "edition",
                "rulesetRevision",
                "registryRevision",
                "revision",
                "roles",
            ],
            "definition",
        )?;
        let id = text(field(entries, "id"))
            .ok_or_else(|| frozen_error("the frozen definition needs an id."))?;
        let name = text(field(entries, "name"))
            .ok_or_else(|| frozen_error("the frozen definition needs a name."))?;
        let edition = text(field(entries, "edition"))
            .ok_or_else(|| frozen_error("the frozen definition needs an edition."))?;
        if !matches!(edition.as_str(), "tb" | "bmr" | "snv" | "custom") {
            return Err(frozen_error("the frozen definition edition is invalid."));
        }
        let ruleset_revision = text(field(entries, "rulesetRevision"))
            .ok_or_else(|| frozen_error("the frozen definition needs a ruleset revision."))?;
        let registry_revision = text(field(entries, "registryRevision"))
            .filter(|value| value.chars().all(|character| character.is_ascii_digit()))
            .ok_or_else(|| frozen_error("the frozen definition needs a registry revision."))?;
        let version = rulesets::RulesetVersion::parse(&ruleset_revision)
            .ok_or_else(|| frozen_error("the frozen definition ruleset revision is unknown."))?;
        if !rulesets::freezes_script_definition(version) {
            return Err(frozen_error(
                "the frozen definition ruleset revision predates the contract.",
            ));
        }
        let Some(Value::Array(role_values)) = field(entries, "roles") else {
            return Err(frozen_error("the frozen definition needs a role list."));
        };
        if role_values.is_empty() {
            return Err(frozen_error("the frozen definition has no roles."));
        }
        let mut roles = Vec::with_capacity(role_values.len());
        for value in role_values {
            roles.push(ResolvedRole::from_value(value)?);
        }
        let mut seen = std::collections::HashSet::with_capacity(roles.len());
        for role in &roles {
            if !seen.insert(role.id.clone()) {
                return Err(frozen_error("the frozen definition repeats a role."));
            }
        }
        let revision = text(field(entries, "revision"))
            .and_then(|value| value.parse::<u64>().ok())
            .ok_or_else(|| frozen_error("the frozen definition revision is invalid."))?;
        let mut definition = Self {
            id,
            name,
            edition,
            ruleset_revision,
            registry_revision,
            roles,
            revision: 0,
        };
        let expected = revision_of(&Value::Object(definition.body()));
        if revision != expected {
            return Err(frozen_error(
                "the frozen definition revision does not match its content.",
            ));
        }
        definition.revision = revision;
        Ok(definition)
    }
}

/// The persisted definition, when the state carries one.
pub fn frozen_definition(
    state: &crate::state::State,
) -> Option<Result<ResolvedScriptDefinition, ScriptError>> {
    state
        .get("scriptDefinition")
        .map(ResolvedScriptDefinition::from_value)
}

/// Writes the resolved definition for a new game or a script change.
pub fn set_frozen_definition(
    state: &mut crate::state::State,
    script: &ScriptDefinition,
    version: &str,
) {
    state.set(
        "scriptDefinition",
        resolve_script_with(script, version).to_value(),
    );
}

/// Validates a frozen definition against the saved script. A state without the
/// field is legacy and unchanged.
pub fn validate_frozen(state: &crate::state::State) -> Result<(), ScriptError> {
    let Some(result) = frozen_definition(state) else {
        return Ok(());
    };
    let definition = result?;
    let script_value = state
        .get("script")
        .ok_or_else(|| frozen_error("a frozen definition needs a script."))?;
    let script = parse_script(script_value)?;
    if definition.id != script.id {
        return Err(frozen_error(
            "the frozen definition does not match the saved script id.",
        ));
    }
    let ids: Vec<String> = definition
        .roles
        .iter()
        .map(|role| role.id.clone())
        .collect();
    if ids != script.roles {
        return Err(frozen_error(
            "the frozen definition does not match the saved script roles.",
        ));
    }
    Ok(())
}

/// Night position from the frozen definition when one exists, otherwise from
/// the live registry. A malformed definition returns no position: live
/// metadata is never substituted for frozen data.
pub fn night_position(state: &crate::state::State, role_id: &str, first: bool) -> Option<u32> {
    match frozen_definition(state) {
        Some(Ok(definition)) => definition
            .roles
            .iter()
            .find(|role| role.id == role_id)
            .and_then(|role| {
                if first {
                    role.first_night
                } else {
                    role.other_night
                }
            }),
        Some(Err(_)) => None,
        None => crate::registry::night_position(role_id, first),
    }
}

/// Team from the frozen definition when one exists, otherwise from the live
/// registry.
pub fn team_in(state: &crate::state::State, role_id: &str) -> Option<registry::Team> {
    match frozen_definition(state) {
        Some(Ok(definition)) => definition
            .roles
            .iter()
            .find(|role| role.id == role_id)
            .map(|role| role.team),
        Some(Err(_)) => None,
        None => crate::registry::team_of(role_id),
    }
}

/// Whether the frozen definition lists the role, or the live registry knows it.
pub fn role_is_known(state: &crate::state::State, role_id: &str) -> bool {
    match frozen_definition(state) {
        Some(Ok(definition)) => definition.roles.iter().any(|role| role.id == role_id),
        Some(Err(_)) => false,
        None => crate::registry::is_registered(role_id) || crate::registry::is_official(role_id),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use grimoria_wire::Value;

    fn script(roles: &[&str]) -> ScriptDefinition {
        let list = roles
            .iter()
            .map(|role| format!("\"{role}\""))
            .collect::<Vec<_>>()
            .join(",");
        let text = format!(r#"{{"id":"test","name":"Test","edition":"custom","roles":[{list}]}}"#);
        parse_script(&Value::parse(&text).unwrap()).unwrap()
    }

    #[test]
    fn a_registered_pool_is_automatic() {
        let verdict = compatibility(&script(&["imp", "poisoner", "washerwoman"]));
        assert_eq!(verdict.level, Support::Verified);
        assert!(verdict.automatic);
        assert_eq!(verdict.verified, 3);
    }

    #[test]
    fn an_unregistered_official_role_is_unsupported_not_unknown() {
        let verdict = compatibility(&script(&["imp", "alchemist"]));
        assert_eq!(verdict.level, Support::Unsupported);
        assert!(!verdict.automatic);
        assert_eq!(verdict.unknown, vec!["alchemist".to_string()]);
    }

    #[test]
    fn the_innkeeper_protects_two_and_makes_one_drunk() {
        use crate::command::Inputs;
        use grimoria_wire::Wtf16;

        let mut state =
            crate::tb::setup::create_game(7, &Wtf16::from_utf8("2026-11-28T00:00:00.000Z"));
        let bag = Value::parse(
            r#"{"id":"inn-s1","type":"bagUpdate","payload":{"patch":{"script":{"id":"inn-steps","name":"Inn","edition":"custom","source":"file","roles":["chef","empath","soldier","monk","innkeeper","poisoner","imp","washerwoman","librarian","investigator"]},"count":7,"resetRoster":true,"roles":["chef","empath","soldier","monk","innkeeper","poisoner","imp"],"bluffs":["washerwoman","librarian","investigator"]}}}"#,
        )
        .unwrap();
        let inputs = |id: &str| {
            Inputs::parse(&format!(
                r#"{{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"{id}"}}"#
            ))
            .unwrap()
        };
        let _ = crate::apply(&mut state, &bag, &inputs("inn-s1"));
        let start = Value::parse(r#"{"id":"inn-s2","type":"startGame","payload":{}}"#).unwrap();
        let _ = crate::apply(&mut state, &start, &inputs("inn-s2"));
        let mut context = crate::kernel::ExecutionContext::new(
            Wtf16::from_utf8("inn-step"),
            Wtf16::from_utf8("2026-11-28T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            &state,
        );
        crate::tb::model::with_state_object(&mut state, |root| {
            if let Some(night) = crate::tb::model::field_mut(root, "night") {
                crate::tb::model::set(night, "number", Value::Number(2.0));
                crate::tb::model::set(night, "queue", Value::Array(Vec::new()));
            }
        });
        crate::tb::model::set_text(&mut state, "phase", "night");
        crate::tb::night::start_night(&mut state, &mut context).expect("night two starts");
        let queue = crate::tb::night::night_queue(&state);
        let step = queue
            .iter()
            .find(|step| crate::tb::model::string_eq(step, "roleId", "innkeeper"))
            .expect("the innkeeper wakes");
        let key = crate::tb::model::string(step, "key")
            .and_then(|value| value.to_utf8().ok())
            .expect("step key");
        let actor = crate::tb::model::string(step, "actorId").expect("actor");
        let targets: Vec<Wtf16> = crate::tb::model::order(&state)
            .into_iter()
            .filter(|id| id != &actor)
            .take(2)
            .collect();
        let first_text = targets[0].to_utf8().expect("first");
        let second_text = targets[1].to_utf8().expect("second");
        let options = Value::parse(&format!(
            r#"{{"targetIds":["{first_text}","{second_text}"],"drunkId":"{second_text}"}}"#
        ))
        .unwrap();
        crate::tb::night::complete_step(&mut state, &mut context, &key, &options)
            .expect("the step completes");
        let effects = crate::tb::model::array(state.value(), "effects");
        assert_eq!(
            effects
                .iter()
                .filter(|effect| crate::tb::model::string_eq(effect, "kind", "safe"))
                .count(),
            2
        );
        assert!(effects.iter().any(|effect| {
            crate::tb::model::string_eq(effect, "kind", "drunk")
                && crate::tb::model::string(effect, "targetId") == Some(targets[1].clone())
        }));
        let imp = crate::tb::model::first_actor(&state, "imp").expect("imp");
        assert!(matches!(
            crate::tb::death::resolve_attack(&mut state, &mut context, &imp, &targets[0], None),
            crate::tb::death::Attack::NoDeath(_)
        ));
    }

    #[test]
    fn the_assassin_bypasses_protection_once() {
        use crate::command::Inputs;
        use grimoria_wire::Wtf16;

        let mut state =
            crate::tb::setup::create_game(7, &Wtf16::from_utf8("2026-11-28T00:00:00.000Z"));
        let bag = Value::parse(
            r#"{"id":"assassin-s1","type":"bagUpdate","payload":{"patch":{"script":{"id":"assassin-steps","name":"Assassin","edition":"custom","source":"file","roles":["chef","empath","soldier","monk","virgin","assassin","imp","washerwoman","librarian","investigator"]},"count":7,"resetRoster":true,"roles":["chef","empath","soldier","monk","virgin","assassin","imp"],"bluffs":["washerwoman","librarian","investigator"]}}}"#,
        )
        .unwrap();
        let inputs = |id: &str| {
            Inputs::parse(&format!(
                r#"{{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"{id}"}}"#
            ))
            .unwrap()
        };
        let _ = crate::apply(&mut state, &bag, &inputs("assassin-s1"));
        let start =
            Value::parse(r#"{"id":"assassin-s2","type":"startGame","payload":{}}"#).unwrap();
        let _ = crate::apply(&mut state, &start, &inputs("assassin-s2"));
        let mut context = crate::kernel::ExecutionContext::new(
            Wtf16::from_utf8("assassin-step"),
            Wtf16::from_utf8("2026-11-28T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            &state,
        );
        crate::tb::model::with_state_object(&mut state, |root| {
            if let Some(night) = crate::tb::model::field_mut(root, "night") {
                crate::tb::model::set(night, "number", Value::Number(2.0));
                crate::tb::model::set(night, "queue", Value::Array(Vec::new()));
            }
        });
        crate::tb::model::set_text(&mut state, "phase", "night");
        crate::tb::night::start_night(&mut state, &mut context).expect("night two starts");
        let queue = crate::tb::night::night_queue(&state);
        let step = queue
            .iter()
            .find(|step| crate::tb::model::string_eq(step, "roleId", "assassin"))
            .expect("the assassin wakes");
        let key = crate::tb::model::string(step, "key")
            .and_then(|value| value.to_utf8().ok())
            .expect("step key");
        let soldier = crate::tb::model::first_actor(&state, "soldier").expect("soldier");
        let soldier_text = soldier.to_utf8().expect("soldier text");
        let options = Value::parse(&format!(r#"{{"targetIds":["{soldier_text}"]}}"#)).unwrap();
        crate::tb::night::complete_step(&mut state, &mut context, &key, &options)
            .expect("the step completes");
        assert!(!crate::tb::model::is_alive(&state, &soldier));
        let death = crate::tb::model::array(state.value(), "deaths")
            .last()
            .cloned()
            .expect("the assassin death is recorded");
        assert_eq!(
            crate::tb::model::boolean(&death, "bypassProtection"),
            Some(true),
            "the assassin death records its protection bypass"
        );
        assert_eq!(
            crate::tb::model::string(&death, "cause").and_then(|value| value.to_utf8().ok()),
            Some("ability".to_string())
        );
        assert!(crate::tb::model::used_flag(
            &state,
            &crate::tb::model::first_actor(&state, "assassin").expect("assassin"),
            "assassin"
        ));
    }

    #[test]
    fn the_devil_advocate_protects_the_chosen_execution() {
        use crate::command::Inputs;
        use grimoria_wire::Wtf16;

        let mut state =
            crate::tb::setup::create_game(7, &Wtf16::from_utf8("2026-11-28T00:00:00.000Z"));
        let bag = Value::parse(
            r#"{"id":"da-s1","type":"bagUpdate","payload":{"patch":{"script":{"id":"da-steps","name":"DA","edition":"custom","source":"file","roles":["chef","empath","soldier","monk","virgin","devilsadvocate","imp","washerwoman","librarian","investigator"]},"count":7,"resetRoster":true,"roles":["chef","empath","soldier","monk","virgin","devilsadvocate","imp"],"bluffs":["washerwoman","librarian","investigator"]}}}"#,
        )
        .unwrap();
        let inputs = |id: &str| {
            Inputs::parse(&format!(
                r#"{{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"{id}"}}"#
            ))
            .unwrap()
        };
        let _ = crate::apply(&mut state, &bag, &inputs("da-s1"));
        let start = Value::parse(r#"{"id":"da-s2","type":"startGame","payload":{}}"#).unwrap();
        let _ = crate::apply(&mut state, &start, &inputs("da-s2"));
        let queue = crate::tb::night::night_queue(&state);
        let step = queue
            .iter()
            .find(|step| crate::tb::model::string_eq(step, "roleId", "devilsadvocate"))
            .expect("the Devil Advocate wakes");
        let key = crate::tb::model::string(step, "key")
            .and_then(|value| value.to_utf8().ok())
            .expect("step key");
        let actor = crate::tb::model::string(step, "actorId").expect("actor");
        let target = crate::tb::model::order(&state)
            .into_iter()
            .find(|id| id != &actor)
            .expect("target");
        let target_text = target.to_utf8().expect("target text");
        let mut context = crate::kernel::ExecutionContext::new(
            Wtf16::from_utf8("da-step"),
            Wtf16::from_utf8("2026-11-28T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            &state,
        );
        let options = Value::parse(&format!(r#"{{"targetIds":["{target_text}"]}}"#)).unwrap();
        crate::tb::night::complete_step(&mut state, &mut context, &key, &options)
            .expect("the step completes");
        let effects = crate::tb::model::array(state.value(), "effects");
        assert!(effects.iter().any(|effect| {
            crate::tb::model::string_eq(effect, "kind", "survives-execution")
                && crate::tb::model::string(effect, "targetId") == Some(target.clone())
        }));
        assert!(
            crate::tb::death::kill(&mut state, &mut context, &target, "execution", "day", 1)
                .is_none()
        );
        assert!(crate::tb::model::is_alive(&state, &target));
    }

    #[test]
    fn the_sailor_step_makes_the_chosen_player_drunk() {
        use crate::command::Inputs;
        use grimoria_wire::Wtf16;

        let mut state =
            crate::tb::setup::create_game(7, &Wtf16::from_utf8("2026-11-28T00:00:00.000Z"));
        let bag = Value::parse(
            r#"{"id":"sailor-s1","type":"bagUpdate","payload":{"patch":{"script":{"id":"sailor-steps","name":"Sailor","edition":"custom","source":"file","roles":["chef","empath","soldier","monk","sailor","poisoner","imp","washerwoman","librarian","investigator"]},"count":7,"resetRoster":true,"roles":["chef","empath","soldier","monk","sailor","poisoner","imp"],"bluffs":["washerwoman","librarian","investigator"]}}}"#,
        )
        .unwrap();
        let inputs = |id: &str| {
            Inputs::parse(&format!(
                r#"{{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"{id}"}}"#
            ))
            .unwrap()
        };
        let _ = crate::apply(&mut state, &bag, &inputs("sailor-s1"));
        let start = Value::parse(r#"{"id":"sailor-s2","type":"startGame","payload":{}}"#).unwrap();
        let _ = crate::apply(&mut state, &start, &inputs("sailor-s2"));
        let queue = crate::tb::night::night_queue(&state);
        let step = queue
            .iter()
            .find(|step| crate::tb::model::string_eq(step, "roleId", "sailor"))
            .expect("the sailor wakes");
        let key = crate::tb::model::string(step, "key")
            .and_then(|value| value.to_utf8().ok())
            .expect("step key");
        let actor = crate::tb::model::string(step, "actorId").expect("actor");
        let target = crate::tb::model::order(&state)
            .into_iter()
            .find(|id| id != &actor)
            .expect("target");
        let target_text = target.to_utf8().expect("target text");
        let mut context = crate::kernel::ExecutionContext::new(
            Wtf16::from_utf8("sailor-step"),
            Wtf16::from_utf8("2026-11-28T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            &state,
        );
        let bare = Value::parse(&format!(r#"{{"targetIds":["{target_text}"]}}"#)).unwrap();
        assert!(matches!(
            crate::tb::night::complete_step(&mut state, &mut context, &key, &bare),
            Err(crate::tb::night::StepProblem::Choice { .. })
        ));
        let options = Value::parse(&format!(
            r#"{{"targetIds":["{target_text}"],"drunkId":"{target_text}"}}"#
        ))
        .unwrap();
        crate::tb::night::complete_step(&mut state, &mut context, &key, &options)
            .expect("the step completes");
        let effects = crate::tb::model::array(state.value(), "effects");
        assert!(effects.iter().any(|effect| {
            crate::tb::model::string_eq(effect, "kind", "drunk")
                && crate::tb::model::string(effect, "targetId") == Some(target.clone())
        }));
    }

    #[test]
    fn a_mixed_game_builds_a_registry_ordered_night_queue() {
        use crate::command::Inputs;
        use grimoria_wire::Wtf16;

        let at = Wtf16::from_utf8("2026-11-28T00:00:00.000Z");
        let mut state = crate::tb::setup::create_game(7, &at);
        let inputs = |id: &str| {
            Inputs::parse(&format!(
                r#"{{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"{id}"}}"#
            ))
            .expect("inputs")
        };
        let bag = r#"{"id":"queue-1","type":"bagUpdate","payload":{"patch":{"script":{"id":"queue-mixed","name":"Queue","edition":"custom","source":"file","roles":["chef","empath","soldier","monk","virgin","poisoner","pukka","washerwoman","librarian","investigator"]},"count":7,"resetRoster":true,"roles":["chef","empath","soldier","monk","virgin","poisoner","pukka"],"bluffs":["washerwoman","librarian","investigator"]}}}"#;
        let response = crate::apply(&mut state, &Value::parse(bag).unwrap(), &inputs("queue-1"));
        assert_eq!(
            field_if_object(&response, "status").as_deref(),
            Some("allowed")
        );
        assert!(crate::tb::setup::setup_problems(&state).is_empty());
        let start = Value::parse(r#"{"id":"queue-2","type":"startGame","payload":{}}"#).unwrap();
        let started = crate::apply(&mut state, &start, &inputs("queue-2"));
        assert_eq!(
            field_if_object(&started, "status").as_deref(),
            Some("allowed"),
            "{}",
            started.to_wire()
        );
        let queue = crate::tb::night::night_queue(&state);
        assert!(
            queue
                .iter()
                .any(|step| crate::tb::model::string_eq(step, "roleId", "pukka")),
            "the BMR role has a step"
        );
        assert!(
            queue
                .iter()
                .any(|step| crate::tb::model::string_eq(step, "roleId", "chef")),
            "a TB role keeps its step"
        );
    }

    #[test]
    fn a_mixed_bag_validates_through_the_registry() {
        use crate::command::Inputs;
        use grimoria_wire::Wtf16;

        let at = Wtf16::from_utf8("2026-11-28T00:00:00.000Z");
        let mut state = crate::tb::setup::create_game(7, &at);
        let command = Value::parse(
            r#"{"id":"mixed-1","type":"bagUpdate","payload":{"patch":{"script":{"id":"mixed-gate","name":"Mixed","edition":"custom","source":"file","roles":["washerwoman","investigator","fortuneteller","monk","soldier","poisoner","balloonist","pukka","librarian","ravenkeeper","virgin"]},"count":7,"resetRoster":true,"roles":["washerwoman","investigator","fortuneteller","monk","soldier","poisoner","pukka"],"bluffs":["librarian","ravenkeeper","virgin"]}}}"#,
        )
        .unwrap();
        let inputs = Inputs::parse(
            r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"mixed-1"}"#,
        )
        .unwrap();
        let response = crate::apply(&mut state, &command, &inputs);
        assert_eq!(
            field_if_object(&response, "status").as_deref(),
            Some("allowed")
        );
        assert!(
            crate::tb::setup::setup_problems(&state).is_empty(),
            "{:?}",
            crate::tb::setup::setup_problems(&state)
        );
        let verdict = compatibility(&parse_script(state.get("script").unwrap()).unwrap());
        assert_eq!(verdict.level, Support::Unsupported);
        assert!(!verdict.automatic);
    }

    #[test]
    fn a_roster_reset_without_a_script_keeps_the_current_script() {
        use crate::command::Inputs;
        use grimoria_wire::Wtf16;

        let at = Wtf16::from_utf8("2026-11-28T00:00:00.000Z");
        let mut state = crate::tb::setup::create_game(7, &at);
        let inputs = |id: &str| {
            Inputs::parse(&format!(
                r#"{{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"{id}"}}"#
            ))
            .expect("inputs")
        };
        let first = Value::parse(
            r#"{"id":"keep-1","type":"bagUpdate","payload":{"patch":{"script":{"id":"keep-mixed","name":"Keep","edition":"custom","source":"file","roles":["washerwoman","investigator","fortuneteller","monk","soldier","poisoner","imp","librarian","ravenkeeper","virgin"]},"count":7,"resetRoster":true,"roles":["washerwoman","investigator","fortuneteller","monk","soldier","poisoner","imp"],"bluffs":["librarian","ravenkeeper","virgin"]}}}"#,
        )
        .unwrap();
        let response = crate::apply(&mut state, &first, &inputs("keep-1"));
        assert_eq!(
            field_if_object(&response, "status").as_deref(),
            Some("allowed")
        );
        let before = state.get("script").cloned();
        let before_id = state.get("scriptId").cloned();

        let second = Value::parse(
            r#"{"id":"keep-2","type":"bagUpdate","payload":{"patch":{"count":8,"roles":["washerwoman","investigator","fortuneteller","monk","soldier","poisoner","imp","ravenkeeper"]}}}"#,
        )
        .unwrap();
        let response = crate::apply(&mut state, &second, &inputs("keep-2"));
        assert_eq!(
            field_if_object(&response, "status").as_deref(),
            Some("allowed")
        );
        assert_eq!(state.get("scriptId").cloned(), before_id);
        assert_eq!(state.get("script").cloned(), before);
    }

    #[test]
    fn a_script_round_trip_keeps_the_certified_revision() {
        let parsed = parse_script(
            &Value::parse(
                r#"{"id":"r","name":"R","edition":"custom","source":"file","manualOnly":false,"rulesetRevision":"rev-1","roles":[]}"#,
            )
            .unwrap(),
        )
        .unwrap();
        let again = parse_script(&parsed.to_value()).unwrap();
        assert_eq!(again.ruleset_revision.as_deref(), Some("rev-1"));
        assert!(!again.manual_only);
    }

    #[test]
    fn a_manual_only_script_is_not_automatic() {
        let mut parsed = script(&["imp", "poisoner"]);
        parsed.manual_only = true;
        let verdict = compatibility(&parsed);
        assert!(!verdict.automatic);
    }

    #[test]
    fn a_test_character_is_added_through_the_registry_alone() {
        use crate::registry::{CapabilityKind, CharacterDefinition, Edition, Registry, Team};

        const TEST_CAPABILITIES: &[CapabilityKind] = &[];
        let extra = CharacterDefinition {
            id: "test-bmr",
            name: "Test BMR",
            team: Team::Townsfolk,
            edition: Edition::Bmr,
            first_night: None,
            other_night: None,
            setup: false,
            support: Support::Verified,
            oldid: "r0",
            capabilities: TEST_CAPABILITIES,
        };
        let mut characters = registry::all().to_vec();
        characters.push(extra);
        let local = Registry::new(&characters);
        let mixed = parse_script_with(
            &local,
            &Value::parse(r#"{"id":"mixed","edition":"custom","roles":["imp","test-bmr"]}"#)
                .unwrap(),
        )
        .unwrap();
        let verdict = compatibility_with(&local, &mixed);
        assert_eq!(verdict.level, Support::Verified);
        assert!(verdict.automatic);
        assert_eq!(verdict.verified, 2);

        let unregistered = parse_script_with(
            &local,
            &Value::parse(r#"{"id":"x","roles":["imp","alchemist"]}"#).unwrap(),
        )
        .unwrap();
        assert_eq!(
            compatibility_with(&local, &unregistered).level,
            Support::Unsupported
        );
    }

    #[test]
    fn an_unknown_role_rejects_the_parse() {
        let error = parse_script(&Value::parse(r#"{"id":"x","roles":["notarole"]}"#).unwrap())
            .expect_err("rejected");
        assert_eq!(error.code, "error.unknown");
    }

    #[test]
    fn roles_are_deduped_and_order_is_preserved() {
        let parsed = script(&["imp", "poisoner", "imp"]);
        assert_eq!(parsed.roles, vec!["imp", "poisoner"]);
    }

    #[test]
    fn a_script_definition_sets_and_runs_without_code_changes() {
        use crate::command::Inputs;
        use grimoria_wire::Wtf16;

        let at = Wtf16::from_utf8("2026-11-28T00:00:00.000Z");
        let mut state = crate::tb::setup::create_game(7, &at);
        let inputs = |id: &str| {
            Inputs::parse(&format!(
                r#"{{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"{id}"}}"#
            ))
            .expect("inputs")
        };
        let bag_value = Value::parse(
            r#"["washerwoman","investigator","fortuneteller","monk","soldier","poisoner","imp"]"#,
        )
        .unwrap();
        let bluffs_value = Value::parse(r#"["librarian","ravenkeeper","virgin"]"#).unwrap();
        let mut script_roles = match &bag_value {
            Value::Array(entries) => entries.clone(),
            _ => Vec::new(),
        };
        if let Value::Array(entries) = &bluffs_value {
            script_roles.extend(entries.iter().cloned());
        }
        let text = |value: &str| Value::String(grimoria_wire::Wtf16::from_utf8(value));
        let script = Value::Object(vec![
            (grimoria_wire::Wtf16::from_utf8("id"), text("gate-mixed")),
            (grimoria_wire::Wtf16::from_utf8("name"), text("Gate")),
            (grimoria_wire::Wtf16::from_utf8("edition"), text("custom")),
            (grimoria_wire::Wtf16::from_utf8("source"), text("file")),
            (
                grimoria_wire::Wtf16::from_utf8("roles"),
                Value::Array(script_roles),
            ),
        ]);
        let patch = Value::Object(vec![
            (grimoria_wire::Wtf16::from_utf8("script"), script),
            (grimoria_wire::Wtf16::from_utf8("count"), Value::Number(7.0)),
            (
                grimoria_wire::Wtf16::from_utf8("resetRoster"),
                Value::Bool(true),
            ),
            (grimoria_wire::Wtf16::from_utf8("roles"), bag_value),
            (grimoria_wire::Wtf16::from_utf8("bluffs"), bluffs_value),
        ]);
        let command = Value::Object(vec![
            (grimoria_wire::Wtf16::from_utf8("id"), text("gate-1")),
            (grimoria_wire::Wtf16::from_utf8("type"), text("bagUpdate")),
            (
                grimoria_wire::Wtf16::from_utf8("payload"),
                Value::Object(vec![(grimoria_wire::Wtf16::from_utf8("patch"), patch)]),
            ),
        ]);
        let response = crate::apply(&mut state, &command, &inputs("gate-1"));
        assert_eq!(
            field_if_object(&response, "status").as_deref(),
            Some("allowed"),
            "{}",
            response.to_wire().len()
        );
        assert_eq!(
            state.get("scriptId").and_then(|value| match value {
                Value::String(value) => value.to_utf8().ok(),
                _ => None,
            }),
            Some("gate-mixed".to_string())
        );
        let script = parse_script(state.get("script").expect("script")).unwrap();
        assert_eq!(compatibility(&script).level, Support::Verified);

        let start = Value::parse(r#"{"id":"gate-2","type":"startGame","payload":{}}"#).unwrap();
        let started = crate::apply(&mut state, &start, &inputs("gate-2"));
        assert_eq!(
            field_if_object(&started, "status").as_deref(),
            Some("allowed"),
            "{}",
            started.to_wire()
        );
        let notes = Value::parse(r#"{"id":"gate-3","type":"setNotes","payload":{"notes":"gate"}}"#)
            .unwrap();
        let applied = crate::apply(&mut state, &notes, &inputs("gate-3"));
        assert_eq!(
            field_if_object(&applied, "status").as_deref(),
            Some("allowed")
        );
    }

    fn field_if_object(value: &Value, name: &str) -> Option<String> {
        let Value::Object(entries) = value else {
            return None;
        };
        let field = entries
            .iter()
            .find(|(key, _)| key.to_utf8().ok().as_deref() == Some(name))
            .map(|(_, value)| value)?;
        match field {
            Value::String(text) => text.to_utf8().ok(),
            _ => None,
        }
    }

    #[test]
    fn an_unclassified_snapshot_pair_makes_the_script_unsupported() {
        let verdict = compatibility(&script(&["alchemist", "spy"]));
        assert_eq!(verdict.level, Support::Unsupported);
        assert!(!verdict.automatic);
        assert!(!verdict.jinxes.is_empty());
    }
}
