//! Global character registry.
//!
//! One record per character holds the stable id, team, edition, ability key,
//! night positions, setup flag, support level, pinned source and capabilities.
//! The official snapshot supplies the known-official set, so a character can be
//! known without being registered.

use std::sync::LazyLock;

use grimoria_wire::Value;

/// The official roles snapshot committed in `docs/official/roles.json`.
const OFFICIAL_ROLES: &str = include_str!("../../../docs/official/roles.json");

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

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "townsfolk" => Some(Self::Townsfolk),
            "outsider" => Some(Self::Outsider),
            "minion" => Some(Self::Minion),
            "demon" => Some(Self::Demon),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Edition {
    Tb,
    Bmr,
    Snv,
    Carousel,
}

impl Edition {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Tb => "tb",
            Self::Bmr => "bmr",
            Self::Snv => "snv",
            Self::Carousel => "carousel",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "tb" => Some(Self::Tb),
            "bmr" => Some(Self::Bmr),
            "snv" => Some(Self::Snv),
            "carousel" => Some(Self::Carousel),
            _ => None,
        }
    }
}

/// The weakest support level wins when a script combines characters.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Support {
    Unsupported,
    Storyteller,
    Verified,
}

impl Support {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Unsupported => "unsupported",
            Self::Storyteller => "requires-storyteller-choice",
            Self::Verified => "verified",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "unsupported" => Some(Self::Unsupported),
            "requires-storyteller-choice" => Some(Self::Storyteller),
            "verified" => Some(Self::Verified),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CapabilityKind {
    Setup,
    NightStep,
    DeathStep,
    DeathTrigger,
    DayAction,
    Win,
    Transformation,
    Information,
    Adjudication,
    Execution,
    Nomination,
    Vote,
    Effect,
}

#[derive(Clone, Copy, Debug)]
pub struct CharacterDefinition {
    pub id: &'static str,
    pub name: &'static str,
    pub team: Team,
    pub edition: Edition,
    pub first_night: Option<u32>,
    pub other_night: Option<u32>,
    pub setup: bool,
    pub support: Support,
    pub oldid: &'static str,
    pub capabilities: &'static [CapabilityKind],
}

const INFO: &[CapabilityKind] = &[CapabilityKind::Information];

/// Trouble Brewing records. Other editions register their own records in the
/// same table; a character is registered exactly once.
/// FNV-1a 64 over the canonical metadata of every registered character.
/// The frozen script definition records it so replay can detect registry
/// drift; it never feeds gameplay in this slice.
pub fn revision() -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for character in CHARACTERS {
        let text = format!(
            "{}|{}|{}|{}|{}|{}|{}|{}\n",
            character.id,
            character.team.as_str(),
            character.edition.as_str(),
            character.oldid,
            character
                .first_night
                .map_or_else(String::new, |value| value.to_string()),
            character
                .other_night
                .map_or_else(String::new, |value| value.to_string()),
            character.setup,
            character.support.as_str(),
        );
        for byte in text.as_bytes() {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
    hash
}

pub const CHARACTERS: &[CharacterDefinition] = &[
    CharacterDefinition {
        id: "washerwoman",
        name: "Washerwoman",
        team: Team::Townsfolk,
        edition: Edition::Tb,
        first_night: Some(51),
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r2630",
        capabilities: INFO,
    },
    CharacterDefinition {
        id: "librarian",
        name: "Librarian",
        team: Team::Townsfolk,
        edition: Edition::Tb,
        first_night: Some(52),
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r1721",
        capabilities: INFO,
    },
    CharacterDefinition {
        id: "investigator",
        name: "Investigator",
        team: Team::Townsfolk,
        edition: Edition::Tb,
        first_night: Some(53),
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r2983",
        capabilities: INFO,
    },
    CharacterDefinition {
        id: "chef",
        name: "Chef",
        team: Team::Townsfolk,
        edition: Edition::Tb,
        first_night: Some(54),
        other_night: None,
        setup: false,
        support: Support::Storyteller,
        oldid: "r2510",
        capabilities: INFO,
    },
    CharacterDefinition {
        id: "empath",
        name: "Empath",
        team: Team::Townsfolk,
        edition: Edition::Tb,
        first_night: Some(55),
        other_night: Some(75),
        setup: false,
        support: Support::Storyteller,
        oldid: "r1724",
        capabilities: INFO,
    },
    CharacterDefinition {
        id: "fortuneteller",
        name: "Fortune Teller",
        team: Team::Townsfolk,
        edition: Edition::Tb,
        first_night: Some(56),
        other_night: Some(76),
        setup: false,
        support: Support::Verified,
        oldid: "r3123",
        capabilities: INFO,
    },
    CharacterDefinition {
        id: "undertaker",
        name: "Undertaker",
        team: Team::Townsfolk,
        edition: Edition::Tb,
        first_night: None,
        other_night: Some(77),
        setup: false,
        support: Support::Verified,
        oldid: "r3115",
        capabilities: INFO,
    },
    CharacterDefinition {
        id: "monk",
        name: "Monk",
        team: Team::Townsfolk,
        edition: Edition::Tb,
        first_night: None,
        other_night: Some(23),
        setup: false,
        support: Support::Verified,
        oldid: "r3124",
        capabilities: &[CapabilityKind::Effect],
    },
    CharacterDefinition {
        id: "ravenkeeper",
        name: "Ravenkeeper",
        team: Team::Townsfolk,
        edition: Edition::Tb,
        first_night: None,
        other_night: Some(74),
        setup: false,
        support: Support::Verified,
        oldid: "r3125",
        capabilities: &[CapabilityKind::DeathTrigger, CapabilityKind::Information],
    },
    CharacterDefinition {
        id: "virgin",
        name: "Virgin",
        team: Team::Townsfolk,
        edition: Edition::Tb,
        first_night: None,
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r1729",
        capabilities: &[CapabilityKind::DayAction],
    },
    CharacterDefinition {
        id: "slayer",
        name: "Slayer",
        team: Team::Townsfolk,
        edition: Edition::Tb,
        first_night: None,
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r3122",
        capabilities: &[CapabilityKind::DayAction, CapabilityKind::Execution],
    },
    CharacterDefinition {
        id: "soldier",
        name: "Soldier",
        team: Team::Townsfolk,
        edition: Edition::Tb,
        first_night: None,
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r3121",
        capabilities: &[CapabilityKind::Effect],
    },
    CharacterDefinition {
        id: "mayor",
        name: "Mayor",
        team: Team::Townsfolk,
        edition: Edition::Tb,
        first_night: None,
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r2995",
        capabilities: &[CapabilityKind::Win, CapabilityKind::Adjudication],
    },
    CharacterDefinition {
        id: "butler",
        name: "Butler",
        team: Team::Outsider,
        edition: Edition::Tb,
        first_night: Some(57),
        other_night: Some(90),
        setup: false,
        support: Support::Verified,
        oldid: "r3120",
        capabilities: &[CapabilityKind::Vote],
    },
    CharacterDefinition {
        id: "drunk",
        name: "Drunk",
        team: Team::Outsider,
        edition: Edition::Tb,
        first_night: None,
        other_night: None,
        setup: true,
        support: Support::Verified,
        oldid: "r3165",
        capabilities: &[CapabilityKind::Setup],
    },
    CharacterDefinition {
        id: "recluse",
        name: "Recluse",
        team: Team::Outsider,
        edition: Edition::Tb,
        first_night: None,
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r3007",
        capabilities: &[CapabilityKind::Adjudication],
    },
    CharacterDefinition {
        id: "saint",
        name: "Saint",
        team: Team::Outsider,
        edition: Edition::Tb,
        first_night: None,
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r3119",
        capabilities: &[CapabilityKind::Win],
    },
    CharacterDefinition {
        id: "poisoner",
        name: "Poisoner",
        team: Team::Minion,
        edition: Edition::Tb,
        first_night: Some(32),
        other_night: Some(16),
        setup: false,
        support: Support::Verified,
        oldid: "r1737",
        capabilities: &[CapabilityKind::Effect],
    },
    CharacterDefinition {
        id: "spy",
        name: "Spy",
        team: Team::Minion,
        edition: Edition::Tb,
        first_night: Some(71),
        other_night: Some(91),
        setup: false,
        support: Support::Verified,
        oldid: "r3118",
        capabilities: &[CapabilityKind::Information, CapabilityKind::Adjudication],
    },
    CharacterDefinition {
        id: "scarletwoman",
        name: "Scarlet Woman",
        team: Team::Minion,
        edition: Edition::Tb,
        first_night: None,
        other_night: Some(32),
        setup: false,
        support: Support::Verified,
        oldid: "r3117",
        capabilities: &[CapabilityKind::Transformation],
    },
    CharacterDefinition {
        id: "baron",
        name: "Baron",
        team: Team::Minion,
        edition: Edition::Tb,
        first_night: None,
        other_night: None,
        setup: true,
        support: Support::Verified,
        oldid: "r2961",
        capabilities: &[CapabilityKind::Setup],
    },
    CharacterDefinition {
        id: "imp",
        name: "Imp",
        team: Team::Demon,
        edition: Edition::Tb,
        first_night: None,
        other_night: Some(39),
        setup: false,
        support: Support::Verified,
        oldid: "r3116",
        capabilities: &[CapabilityKind::NightStep, CapabilityKind::Transformation],
    },
    CharacterDefinition {
        id: "chambermaid",
        name: "Chambermaid",
        team: Team::Townsfolk,
        edition: Edition::Bmr,
        first_night: Some(8),
        other_night: Some(18),
        setup: false,
        support: Support::Verified,
        oldid: "r2966",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "courtier",
        name: "Courtier",
        team: Team::Townsfolk,
        edition: Edition::Bmr,
        first_night: Some(3),
        other_night: Some(1),
        setup: false,
        support: Support::Verified,
        oldid: "r2968",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "exorcist",
        name: "Exorcist",
        team: Team::Townsfolk,
        edition: Edition::Bmr,
        first_night: None,
        other_night: Some(6),
        setup: false,
        support: Support::Verified,
        oldid: "r2973",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "fool",
        name: "Fool",
        team: Team::Townsfolk,
        edition: Edition::Bmr,
        first_night: None,
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r2636",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "gambler",
        name: "Gambler",
        team: Team::Townsfolk,
        edition: Edition::Bmr,
        first_night: None,
        other_night: Some(3),
        setup: false,
        support: Support::Verified,
        oldid: "r3073",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "gossip",
        name: "Gossip",
        team: Team::Townsfolk,
        edition: Edition::Bmr,
        first_night: None,
        other_night: Some(13),
        setup: false,
        support: Support::Verified,
        oldid: "r1773",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "grandmother",
        name: "Grandmother",
        team: Team::Townsfolk,
        edition: Edition::Bmr,
        first_night: Some(7),
        other_night: Some(17),
        setup: false,
        support: Support::Verified,
        oldid: "r2978",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "innkeeper",
        name: "Innkeeper",
        team: Team::Townsfolk,
        edition: Edition::Bmr,
        first_night: None,
        other_night: Some(2),
        setup: false,
        support: Support::Verified,
        oldid: "r3160",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "minstrel",
        name: "Minstrel",
        team: Team::Townsfolk,
        edition: Edition::Bmr,
        first_night: None,
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r2600",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "pacifist",
        name: "Pacifist",
        team: Team::Townsfolk,
        edition: Edition::Bmr,
        first_night: None,
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r2601",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "professor",
        name: "Professor",
        team: Team::Townsfolk,
        edition: Edition::Bmr,
        first_night: None,
        other_night: Some(14),
        setup: false,
        support: Support::Verified,
        oldid: "r1775",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "sailor",
        name: "Sailor",
        team: Team::Townsfolk,
        edition: Edition::Bmr,
        first_night: Some(2),
        other_night: Some(0),
        setup: false,
        support: Support::Verified,
        oldid: "r1768",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "tealady",
        name: "Tea Lady",
        team: Team::Townsfolk,
        edition: Edition::Bmr,
        first_night: None,
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r1777",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "goon",
        name: "Goon",
        team: Team::Outsider,
        edition: Edition::Bmr,
        first_night: None,
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r2977",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "lunatic",
        name: "Lunatic",
        team: Team::Outsider,
        edition: Edition::Bmr,
        first_night: Some(1),
        other_night: Some(5),
        setup: false,
        support: Support::Verified,
        oldid: "r3112",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "moonchild",
        name: "Moonchild",
        team: Team::Outsider,
        edition: Edition::Bmr,
        first_night: None,
        other_night: Some(16),
        setup: false,
        support: Support::Verified,
        oldid: "r1783",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "tinker",
        name: "Tinker",
        team: Team::Outsider,
        edition: Edition::Bmr,
        first_night: None,
        other_night: Some(15),
        setup: false,
        support: Support::Verified,
        oldid: "r1782",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "assassin",
        name: "Assassin",
        team: Team::Minion,
        edition: Edition::Bmr,
        first_night: None,
        other_night: Some(11),
        setup: false,
        support: Support::Verified,
        oldid: "r1786",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "devilsadvocate",
        name: "Devil's Advocate",
        team: Team::Minion,
        edition: Edition::Bmr,
        first_night: Some(5),
        other_night: Some(4),
        setup: false,
        support: Support::Verified,
        oldid: "r2594",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "godfather",
        name: "Godfather",
        team: Team::Minion,
        edition: Edition::Bmr,
        first_night: Some(4),
        other_night: Some(12),
        setup: true,
        support: Support::Verified,
        oldid: "r2394",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "mastermind",
        name: "Mastermind",
        team: Team::Minion,
        edition: Edition::Bmr,
        first_night: None,
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r2993",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "po",
        name: "Po",
        team: Team::Demon,
        edition: Edition::Bmr,
        first_night: None,
        other_night: Some(10),
        setup: false,
        support: Support::Verified,
        oldid: "r3104",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "pukka",
        name: "Pukka",
        team: Team::Demon,
        edition: Edition::Bmr,
        first_night: Some(6),
        other_night: Some(8),
        setup: false,
        support: Support::Verified,
        oldid: "r3074",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "shabaloth",
        name: "Shabaloth",
        team: Team::Demon,
        edition: Edition::Bmr,
        first_night: None,
        other_night: Some(9),
        setup: false,
        support: Support::Verified,
        oldid: "r1790",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "zombuul",
        name: "Zombuul",
        team: Team::Demon,
        edition: Edition::Bmr,
        first_night: None,
        other_night: Some(7),
        setup: false,
        support: Support::Verified,
        oldid: "r3022",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "artist",
        name: "Artist",
        team: Team::Townsfolk,
        edition: Edition::Snv,
        first_night: None,
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r3156",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "clockmaker",
        name: "Clockmaker",
        team: Team::Townsfolk,
        edition: Edition::Snv,
        first_night: Some(6),
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r2967",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "dreamer",
        name: "Dreamer",
        team: Team::Townsfolk,
        edition: Edition::Snv,
        first_night: Some(7),
        other_night: Some(12),
        setup: false,
        support: Support::Verified,
        oldid: "r2904",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "flowergirl",
        name: "Flowergirl",
        team: Team::Townsfolk,
        edition: Edition::Snv,
        first_night: None,
        other_night: Some(13),
        setup: false,
        support: Support::Verified,
        oldid: "r2907",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "juggler",
        name: "Juggler",
        team: Team::Townsfolk,
        edition: Edition::Snv,
        first_night: None,
        other_night: Some(17),
        setup: false,
        support: Support::Verified,
        oldid: "r2401",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "mathematician",
        name: "Mathematician",
        team: Team::Townsfolk,
        edition: Edition::Snv,
        first_night: Some(9),
        other_night: Some(18),
        setup: false,
        support: Support::Verified,
        oldid: "r3153",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "oracle",
        name: "Oracle",
        team: Team::Townsfolk,
        edition: Edition::Snv,
        first_night: None,
        other_night: Some(15),
        setup: false,
        support: Support::Verified,
        oldid: "r2909",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "philosopher",
        name: "Philosopher",
        team: Team::Townsfolk,
        edition: Edition::Snv,
        first_night: Some(0),
        other_night: Some(0),
        setup: false,
        support: Support::Verified,
        oldid: "r2421",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "sage",
        name: "Sage",
        team: Team::Townsfolk,
        edition: Edition::Snv,
        first_night: None,
        other_night: Some(11),
        setup: false,
        support: Support::Verified,
        oldid: "r3009",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "savant",
        name: "Savant",
        team: Team::Townsfolk,
        edition: Edition::Snv,
        first_night: None,
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r2910",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "seamstress",
        name: "Seamstress",
        team: Team::Townsfolk,
        edition: Edition::Snv,
        first_night: Some(8),
        other_night: Some(16),
        setup: false,
        support: Support::Verified,
        oldid: "r1999",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "snakecharmer",
        name: "Snake Charmer",
        team: Team::Townsfolk,
        edition: Edition::Snv,
        first_night: Some(2),
        other_night: Some(1),
        setup: false,
        support: Support::Verified,
        oldid: "r2905",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "towncrier",
        name: "Town Crier",
        team: Team::Townsfolk,
        edition: Edition::Snv,
        first_night: None,
        other_night: Some(14),
        setup: false,
        support: Support::Verified,
        oldid: "r3145",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "barber",
        name: "Barber",
        team: Team::Outsider,
        edition: Edition::Snv,
        first_night: None,
        other_night: Some(9),
        setup: false,
        support: Support::Verified,
        oldid: "r1757",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "klutz",
        name: "Klutz",
        team: Team::Outsider,
        edition: Edition::Snv,
        first_night: None,
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r1758",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "mutant",
        name: "Mutant",
        team: Team::Outsider,
        edition: Edition::Snv,
        first_night: None,
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r1755",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "sweetheart",
        name: "Sweetheart",
        team: Team::Outsider,
        edition: Edition::Snv,
        first_night: None,
        other_night: Some(10),
        setup: false,
        support: Support::Verified,
        oldid: "r2704",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "cerenovus",
        name: "Cerenovus",
        team: Team::Minion,
        edition: Edition::Snv,
        first_night: Some(5),
        other_night: Some(3),
        setup: false,
        support: Support::Verified,
        oldid: "r3048",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "eviltwin",
        name: "Evil Twin",
        team: Team::Minion,
        edition: Edition::Snv,
        first_night: Some(3),
        other_night: None,
        setup: false,
        support: Support::Verified,
        oldid: "r3101",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "pithag",
        name: "Pit-Hag",
        team: Team::Minion,
        edition: Edition::Snv,
        first_night: None,
        other_night: Some(4),
        setup: false,
        support: Support::Verified,
        oldid: "r2998",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "witch",
        name: "Witch",
        team: Team::Minion,
        edition: Edition::Snv,
        first_night: Some(4),
        other_night: Some(2),
        setup: false,
        support: Support::Verified,
        oldid: "r2682",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "fanggu",
        name: "Fang Gu",
        team: Team::Demon,
        edition: Edition::Snv,
        first_night: None,
        other_night: Some(5),
        setup: true,
        support: Support::Verified,
        oldid: "r2974",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "nodashii",
        name: "No Dashii",
        team: Team::Demon,
        edition: Edition::Snv,
        first_night: None,
        other_night: Some(6),
        setup: false,
        support: Support::Verified,
        oldid: "r3158",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "vigormortis",
        name: "Vigormortis",
        team: Team::Demon,
        edition: Edition::Snv,
        first_night: None,
        other_night: Some(8),
        setup: true,
        support: Support::Verified,
        oldid: "r3015",
        capabilities: &[],
    },
    CharacterDefinition {
        id: "vortox",
        name: "Vortox",
        team: Team::Demon,
        edition: Edition::Snv,
        first_night: None,
        other_night: Some(7),
        setup: false,
        support: Support::Verified,
        oldid: "r3017",
        capabilities: &[],
    },
];

#[derive(Clone, Copy)]
pub struct Registry<'a> {
    characters: &'a [CharacterDefinition],
}

impl<'a> Registry<'a> {
    pub const fn new(characters: &'a [CharacterDefinition]) -> Self {
        Self { characters }
    }

    pub fn all(&self) -> &'a [CharacterDefinition] {
        self.characters
    }

    pub fn character(&self, id: &str) -> Option<&'a CharacterDefinition> {
        self.characters.iter().find(|character| character.id == id)
    }

    pub fn team_of(&self, id: &str) -> Option<Team> {
        self.character(id).map(|character| character.team)
    }

    pub fn support_of(&self, id: &str) -> Option<Support> {
        self.character(id).map(|character| character.support)
    }

    pub fn night_position(&self, id: &str, first_night: bool) -> Option<u32> {
        let character = self.character(id)?;
        if first_night {
            character.first_night
        } else {
            character.other_night
        }
    }

    /// Three states: `Some(Ok(record))` registered, `Some(Err(()))` known
    /// official but unregistered, `None` unknown.
    pub fn lookup(&self, id: &str) -> Option<Result<&'a CharacterDefinition, ()>> {
        match self.character(id) {
            Some(record) => Some(Ok(record)),
            None if is_official(id) => Some(Err(())),
            None => None,
        }
    }
}

pub const GLOBAL: Registry<'static> = Registry::new(CHARACTERS);

pub fn all() -> &'static [CharacterDefinition] {
    GLOBAL.all()
}

pub fn character(id: &str) -> Option<&'static CharacterDefinition> {
    GLOBAL.character(id)
}

pub fn is_registered(id: &str) -> bool {
    character(id).is_some()
}

pub fn team_of(id: &str) -> Option<Team> {
    GLOBAL.team_of(id)
}

pub fn support_of(id: &str) -> Option<Support> {
    GLOBAL.support_of(id)
}

pub fn night_position(id: &str, first_night: bool) -> Option<u32> {
    GLOBAL.night_position(id, first_night)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OfficialCharacter {
    pub id: String,
    pub name: String,
    pub team: Option<Team>,
    pub edition: Option<Edition>,
    pub setup: bool,
}

static OFFICIAL: LazyLock<Vec<OfficialCharacter>> = LazyLock::new(|| {
    let Ok(root) = Value::parse(OFFICIAL_ROLES) else {
        return Vec::new();
    };
    let Value::Array(entries) = root else {
        return Vec::new();
    };
    entries
        .into_iter()
        .filter_map(|entry| {
            let Value::Object(fields) = entry else {
                return None;
            };
            let field = |name: &str| {
                fields
                    .iter()
                    .find(|(key, _)| key.to_utf8().ok().as_deref() == Some(name))
                    .map(|(_, value)| value)
            };
            let id = match field("id") {
                Some(Value::String(text)) => text.to_utf8().ok()?,
                _ => return None,
            };
            let name = match field("name") {
                Some(Value::String(text)) => text.to_utf8().ok().unwrap_or_default(),
                _ => String::new(),
            };
            let team = match field("team") {
                Some(Value::String(text)) => text.to_utf8().ok().as_deref().and_then(Team::parse),
                _ => None,
            };
            let edition = match field("edition") {
                Some(Value::String(text)) => {
                    text.to_utf8().ok().as_deref().and_then(Edition::parse)
                }
                _ => None,
            };
            Some(OfficialCharacter {
                id,
                name,
                team,
                edition,
                setup: matches!(field("setup"), Some(Value::Bool(true))),
            })
        })
        .collect()
});

pub fn official() -> &'static [OfficialCharacter] {
    &OFFICIAL
}

pub fn is_official(id: &str) -> bool {
    official().iter().any(|character| character.id == id)
}

/// Three states: `Some(Ok(record))` registered, `Some(Err(()))` known
/// official but unregistered, `None` unknown.
pub fn lookup(id: &str) -> Option<Result<&'static CharacterDefinition, ()>> {
    GLOBAL.lookup(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_registry_is_complete_and_unique() {
        assert_eq!(CHARACTERS.len(), 72);
        let mut ids: Vec<&str> = CHARACTERS.iter().map(|character| character.id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), 72);
        let count = |team: Team, edition: Edition| {
            CHARACTERS
                .iter()
                .filter(|character| character.team == team && character.edition == edition)
                .count()
        };
        assert_eq!(count(Team::Townsfolk, Edition::Tb), 13);
        assert_eq!(count(Team::Outsider, Edition::Tb), 4);
        assert_eq!(count(Team::Minion, Edition::Tb), 4);
        assert_eq!(count(Team::Demon, Edition::Tb), 1);
        assert_eq!(
            CHARACTERS
                .iter()
                .filter(|character| character.edition == Edition::Tb)
                .count(),
            22
        );
        assert_eq!(
            CHARACTERS
                .iter()
                .filter(|character| character.edition == Edition::Bmr)
                .count(),
            25
        );
        assert_eq!(
            CHARACTERS
                .iter()
                .filter(|character| character.edition == Edition::Snv)
                .count(),
            25
        );
        assert!(
            CHARACTERS
                .iter()
                .all(|character| character.oldid.starts_with('r'))
        );
    }

    #[test]
    fn the_official_snapshot_separates_known_from_registered() {
        assert_eq!(official().len(), 181);
        let pukka = character("pukka").expect("pukka is registered");
        assert_eq!(pukka.edition, Edition::Bmr);
        assert_eq!(pukka.team, Team::Demon);
        assert!(matches!(lookup("pukka"), Some(Ok(_))));
        let alchemist = official()
            .iter()
            .find(|character| character.id == "alchemist")
            .expect("alchemist is official");
        assert_eq!(alchemist.edition, Some(Edition::Carousel));
        assert!(character("alchemist").is_none());
        assert!(is_official("alchemist"));
        assert!(matches!(lookup("alchemist"), Some(Err(()))));
        assert!(matches!(lookup("imp"), Some(Ok(record)) if record.id == "imp"));
        assert!(lookup("notarole").is_none());
    }

    #[test]
    fn only_implemented_characters_claim_support() {
        let implemented = [
            "vigormortis",
            "philosopher",
            "fool",
            "tealady",
            "minstrel",
            "pacifist",
            "sailor",
            "innkeeper",
            "devilsadvocate",
            "assassin",
            "zombuul",
            "chambermaid",
            "courtier",
            "exorcist",
            "gambler",
            "professor",
            "gossip",
            "grandmother",
            "goon",
            "lunatic",
            "moonchild",
            "mastermind",
            "po",
            "pukka",
            "shabaloth",
            "tinker",
            "dreamer",
            "artist",
            "savant",
            "juggler",
            "clockmaker",
            "flowergirl",
            "oracle",
            "towncrier",
            "seamstress",
            "mathematician",
            "sweetheart",
            "klutz",
            "sage",
            "snakecharmer",
            "barber",
            "pithag",
            "fanggu",
            "mutant",
            "cerenovus",
            "witch",
            "eviltwin",
            "nodashii",
            "vortox",
            "godfather",
        ];
        for character in CHARACTERS {
            if character.edition != Edition::Tb && !implemented.contains(&character.id) {
                assert_eq!(
                    character.support,
                    Support::Unsupported,
                    "{} has no Rust handler yet",
                    character.id
                );
            }
            if implemented.contains(&character.id) {
                assert_eq!(
                    character.support,
                    Support::Verified,
                    "{} is listed as implemented and must claim support",
                    character.id
                );
            }
        }
    }

    #[test]
    fn the_night_positions_match_the_legacy_table() {
        for id in [
            "washerwoman",
            "librarian",
            "investigator",
            "chef",
            "empath",
            "fortuneteller",
            "undertaker",
            "monk",
            "ravenkeeper",
            "butler",
            "poisoner",
            "spy",
            "scarletwoman",
            "imp",
        ] {
            assert!(
                night_position(id, true).is_some() || night_position(id, false).is_some(),
                "{id}"
            );
        }
        assert_eq!(night_position("imp", false), Some(39));
        assert_eq!(night_position("mayor", false), None);
    }
}
