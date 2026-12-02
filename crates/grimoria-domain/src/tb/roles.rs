//! Trouble Brewing role catalog and official night order.
//!
//! The records live in the global registry; this module exposes the
//! Trouble Brewing view.

pub use crate::registry::Team;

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
    let character = crate::registry::character(id)?;
    Some(Role {
        id: character.id,
        name: character.name,
        team: character.team,
        first_night: character.first_night,
        other_night: character.other_night,
        setup: character.setup,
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
        "chambermaid" => "Горничная",
        "courtier" => "Придворный",
        "exorcist" => "Экзорцист",
        "fool" => "Шут",
        "gambler" => "Азартный Игрок",
        "gossip" => "Сплетница",
        "grandmother" => "Бабушка",
        "innkeeper" => "Трактирщик",
        "minstrel" => "Менестрель",
        "pacifist" => "Пацифист",
        "professor" => "Профессор",
        "sailor" => "Моряк",
        "tealady" => "Травница",
        "goon" => "Наёмник",
        "lunatic" => "Безумец",
        "moonchild" => "Дитя Луны",
        "tinker" => "Механик",
        "assassin" => "Ассасин",
        "devilsadvocate" => "Адвокат Дьявола",
        "godfather" => "Крёстный Отец",
        "mastermind" => "Кукловод",
        "po" => "По",
        "pukka" => "Пукка",
        "shabaloth" => "Шабалот",
        "zombuul" => "Зомбул",
        "artist" => "Художник",
        "clockmaker" => "Часовщик",
        "dreamer" => "Сновидец",
        "flowergirl" => "Цветочница",
        "juggler" => "Жонглёр",
        "mathematician" => "Математик",
        "oracle" => "Оракул",
        "philosopher" => "Философ",
        "sage" => "Мудрец",
        "savant" => "Савант",
        "seamstress" => "Швея",
        "snakecharmer" => "Заклинатель Змей",
        "towncrier" => "Глашатай",
        "barber" => "Цирюльник",
        "klutz" => "Растяпа",
        "mutant" => "Уродец",
        "sweetheart" => "Душечка",
        "cerenovus" => "Цереновус",
        "eviltwin" => "Злой Близнец",
        "pithag" => "Яга",
        "witch" => "Ведьма",
        "fanggu" => "Фань Гу",
        "nodashii" => "Но Даши",
        "vigormortis" => "Вигормортис",
        "vortox" => "Вортокс",
        _ => "Ночной шаг",
    }
}

pub fn team_of(id: &str) -> Option<Team> {
    role(id).map(|role| role.team)
}

pub fn is_tb(id: &str) -> bool {
    crate::registry::character(id)
        .is_some_and(|character| character.edition == crate::registry::Edition::Tb)
}

pub fn composition(count: u32) -> Option<[u32; 4]> {
    COMPOSITION
        .iter()
        .find(|(size, _)| *size == count)
        .map(|(_, composition)| *composition)
}

/// Composition after the setup characters in the bag shift Outsiders. The
/// Godfather direction is the Storyteller's setup choice.
pub fn composition_for_shift(
    count: u32,
    roles: &[String],
    godfather_shift: i32,
) -> Option<[u32; 4]> {
    let mut value = composition(count)?;
    let has = |id: &str| roles.iter().any(|role| role == id);
    let base_outsiders = i32::try_from(value[1]).ok()?;
    let mut outsiders = base_outsiders;
    if has("baron") {
        outsiders += 2;
    }
    if has("godfather") {
        outsiders += godfather_shift;
    }
    if has("fanggu") {
        outsiders += 1;
    }
    // Vigormortis r3015: "[-1 Outsider]". With no Outsider token to remove,
    // the Townsfolk count does not change.
    if has("vigormortis") && outsiders > 0 {
        outsiders -= 1;
    }
    let shift = outsiders - base_outsiders;
    let townsfolk = i32::try_from(value[0]).ok()? - shift;
    value[0] = u32::try_from(townsfolk).ok()?;
    value[1] = u32::try_from(outsiders).ok()?;
    Some(value)
}

/// Composition after the setup characters in the bag shift Outsiders.
pub fn composition_for(count: u32, roles: &[String]) -> Option<[u32; 4]> {
    let mut value = composition(count)?;
    let has = |id: &str| roles.iter().any(|role| role == id);
    let base_outsiders = i32::try_from(value[1]).ok()?;
    let mut outsiders = base_outsiders;
    if has("baron") {
        outsiders += 2;
    }
    // Fang Gu r2974: "There is an extra Outsider in play."
    if has("fanggu") {
        outsiders += 1;
    }
    // Vigormortis r3015: "[-1 Outsider]". With no Outsider token to remove,
    // the Townsfolk count does not change.
    if has("vigormortis") && outsiders > 0 {
        outsiders -= 1;
    }
    let shift = outsiders - base_outsiders;
    let townsfolk = i32::try_from(value[0]).ok()? - shift;
    value[0] = u32::try_from(townsfolk).ok()?;
    value[1] = u32::try_from(outsiders).ok()?;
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
    fn teams_resolve_for_every_registered_edition() {
        assert_eq!(team_of("snakecharmer"), Some(Team::Townsfolk));
        assert_eq!(team_of("mutant"), Some(Team::Outsider));
        assert_eq!(team_of("cerenovus"), Some(Team::Minion));
        assert_eq!(team_of("vortox"), Some(Team::Demon));
        assert_eq!(team_of("imp"), Some(Team::Demon));
        assert_eq!(night_order("snakecharmer", false), Some(1));
        assert_eq!(label_ru("vortox"), "Вортокс");
    }

    #[test]
    fn is_tb_stays_bound_to_the_trouble_brewing_edition() {
        assert!(is_tb("imp"));
        assert!(!is_tb("fanggu"));
        assert!(!is_tb("pukka"));
        assert!(role("pukka").is_some(), "the catalog sees other editions");
    }
}
