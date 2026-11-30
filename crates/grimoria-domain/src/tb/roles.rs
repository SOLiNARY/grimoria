//! Trouble Brewing role catalog and official night order.
//!
//! Data mirrors the pinned TypeScript oracle (`src/core/model/rules.ts`). Only
//! Trouble Brewing roles are registered here; another edition is rejected by
//! `team_of` returning `None`.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Team {
    Townsfolk,
    Outsider,
    Minion,
    Demon,
}

impl Team {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Townsfolk => "townsfolk",
            Self::Outsider => "outsider",
            Self::Minion => "minion",
            Self::Demon => "demon",
        }
    }

    pub fn is_good(self) -> bool {
        matches!(self, Self::Townsfolk | Self::Outsider)
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Role<'a> {
    pub id: &'a str,
    pub name: &'static str,
    pub team: Team,
    pub first_night: Option<u32>,
    pub other_night: Option<u32>,
    pub setup: bool,
}

pub const TB_TOWNSFOLK: [&str; 13] = [
    "washerwoman",
    "librarian",
    "investigator",
    "chef",
    "empath",
    "fortuneteller",
    "undertaker",
    "monk",
    "ravenkeeper",
    "virgin",
    "slayer",
    "soldier",
    "mayor",
];
pub const TB_OUTSIDER: [&str; 4] = ["butler", "drunk", "recluse", "saint"];
pub const TB_MINION: [&str; 4] = ["poisoner", "spy", "scarletwoman", "baron"];
pub const TB_DEMON: [&str; 1] = ["imp"];

pub const ALL: [&str; 22] = [
    "washerwoman",
    "librarian",
    "investigator",
    "chef",
    "empath",
    "fortuneteller",
    "undertaker",
    "monk",
    "ravenkeeper",
    "virgin",
    "slayer",
    "soldier",
    "mayor",
    "butler",
    "drunk",
    "recluse",
    "saint",
    "poisoner",
    "spy",
    "scarletwoman",
    "baron",
    "imp",
];

/// Official composition by player count: townsfolk, outsiders, minions, demons.
pub const COMPOSITION: [(u32, [u32; 4]); 11] = [
    (5, [3, 0, 1, 1]),
    (6, [3, 1, 1, 1]),
    (7, [5, 0, 1, 1]),
    (8, [5, 1, 1, 1]),
    (9, [5, 2, 1, 1]),
    (10, [7, 0, 2, 1]),
    (11, [7, 1, 2, 1]),
    (12, [7, 2, 2, 1]),
    (13, [9, 0, 3, 1]),
    (14, [9, 1, 3, 1]),
    (15, [9, 2, 3, 1]),
];

pub const FIRST_NIGHT: [&str; 11] = [
    "minioninfo",
    "demoninfo",
    "poisoner",
    "washerwoman",
    "librarian",
    "investigator",
    "chef",
    "empath",
    "fortuneteller",
    "butler",
    "spy",
];

pub const OTHER_NIGHT: [&str; 10] = [
    "poisoner",
    "monk",
    "scarletwoman",
    "imp",
    "ravenkeeper",
    "empath",
    "fortuneteller",
    "undertaker",
    "butler",
    "spy",
];

pub fn role(id: &str) -> Option<Role<'_>> {
    let (name, team, first, other, setup) = match id {
        "washerwoman" => ("Washerwoman", Team::Townsfolk, Some(51), None, false),
        "librarian" => ("Librarian", Team::Townsfolk, Some(52), None, false),
        "investigator" => ("Investigator", Team::Townsfolk, Some(53), None, false),
        "chef" => ("Chef", Team::Townsfolk, Some(54), None, false),
        "empath" => ("Empath", Team::Townsfolk, Some(55), Some(75), false),
        "fortuneteller" => ("Fortune Teller", Team::Townsfolk, Some(56), Some(76), false),
        "undertaker" => ("Undertaker", Team::Townsfolk, None, Some(77), false),
        "monk" => ("Monk", Team::Townsfolk, None, Some(23), false),
        "ravenkeeper" => ("Ravenkeeper", Team::Townsfolk, None, Some(74), false),
        "virgin" => ("Virgin", Team::Townsfolk, None, None, false),
        "slayer" => ("Slayer", Team::Townsfolk, None, None, false),
        "soldier" => ("Soldier", Team::Townsfolk, None, None, false),
        "mayor" => ("Mayor", Team::Townsfolk, None, None, false),
        "butler" => ("Butler", Team::Outsider, Some(57), Some(90), false),
        "drunk" => ("Drunk", Team::Outsider, None, None, true),
        "recluse" => ("Recluse", Team::Outsider, None, None, false),
        "saint" => ("Saint", Team::Outsider, None, None, false),
        "poisoner" => ("Poisoner", Team::Minion, Some(32), Some(16), false),
        "spy" => ("Spy", Team::Minion, Some(71), Some(91), false),
        "scarletwoman" => ("Scarlet Woman", Team::Minion, None, Some(32), false),
        "baron" => ("Baron", Team::Minion, None, None, true),
        "imp" => ("Imp", Team::Demon, None, Some(39), false),
        _ => return None,
    };
    Some(Role {
        id,
        name,
        team,
        first_night: first,
        other_night: other,
        setup,
    })
}

pub fn label_ru(id: &str) -> &'static str {
    match id {
        "washerwoman" => "Прачка",
        "librarian" => "Библиотекарь",
        "investigator" => "Сыщик",
        "chef" => "Повар",
        "empath" => "Эмпат",
        "fortuneteller" => "Гадалка",
        "undertaker" => "Гробовщик",
        "monk" => "Монах",
        "ravenkeeper" => "Смотритель Воронов",
        "virgin" => "Девственница",
        "slayer" => "Истребитель",
        "soldier" => "Солдат",
        "mayor" => "Мэр",
        "butler" => "Дворецкий",
        "drunk" => "Пьяница",
        "recluse" => "Затворник",
        "saint" => "Святой",
        "poisoner" => "Отравитель",
        "spy" => "Шпион",
        "scarletwoman" => "Блудница",
        "baron" => "Барон",
        "imp" => "Чёрт",
        _ => "Ночной шаг",
    }
}

pub fn team_of(id: &str) -> Option<Team> {
    role(id).map(|role| role.team)
}

pub fn is_tb(id: &str) -> bool {
    role(id).is_some()
}

pub fn composition(count: u32) -> Option<[u32; 4]> {
    COMPOSITION
        .iter()
        .find(|(size, _)| *size == count)
        .map(|(_, composition)| *composition)
}

/// Composition after the setup characters in the bag shift Outsiders.
pub fn composition_for(count: u32, roles: &[String]) -> Option<[u32; 4]> {
    let mut value = composition(count)?;
    let has = |id: &str| roles.iter().any(|role| role == id);
    let base_outsiders = value[1];
    let mut outsiders = base_outsiders;
    if has("baron") {
        outsiders += 2;
    }
    let shift = outsiders - base_outsiders;
    if shift > value[0] {
        return None;
    }
    value[0] -= shift;
    value[1] = outsiders;
    Some(value)
}

/// Night position used for ordering; unprinted roles sort after the sheet.
pub fn night_order(role_id: &str, first_night: bool) -> Option<u32> {
    if role_id == "minioninfo" {
        return Some(19);
    }
    if role_id == "demoninfo" {
        return Some(23);
    }
    role(role_id).map(|role| {
        if first_night {
            role.first_night
        } else {
            role.other_night
        }
    })?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_catalog_has_the_twenty_two_trouble_brewing_characters() {
        assert_eq!(ALL.len(), 22);
        assert!(ALL.iter().all(|id| role(id).is_some()));
        assert_eq!(
            ALL.iter()
                .filter(|id| team_of(id) == Some(Team::Townsfolk))
                .count(),
            13
        );
        assert_eq!(
            ALL.iter()
                .filter(|id| team_of(id) == Some(Team::Outsider))
                .count(),
            4
        );
    }

    #[test]
    fn baron_adds_two_outsiders() {
        let base = composition_for(8, &[]).unwrap();
        let baron = composition_for(8, &["baron".to_string()]).unwrap();
        assert_eq!(base, [5, 1, 1, 1]);
        assert_eq!(baron, [3, 3, 1, 1]);
    }

    #[test]
    fn roles_of_another_edition_are_not_registered() {
        assert!(role("pukka").is_none());
        assert!(!is_tb("fanggu"));
    }
}
