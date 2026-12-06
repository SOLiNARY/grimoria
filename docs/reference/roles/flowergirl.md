# Flowergirl

- Role id: `flowergirl`
- Team: Townsfolk
- Scenario: Sects & Violets
- Setup: none
- Reminder tokens: Demon Voted, Demon Not Voted
- Wakes: other nights only
- Other-night prompt: Either nod or shake your head.
- Pinned source: [Flowergirl r3362](https://wiki.bloodontheclocktower.com/index.php?title=Flowergirl&oldid=3362)
- Local snapshot: `docs/official/wiki/Flowergirl.r3362.wikitext`

## Ability

> Each night*, you learn if a Demon voted today.

## Clarifications

- The Flowergirl knows if the Demon voted or not.
- A Demon's vote counts whether or not the nominee was executed.
- The Flowergirl does not detect if the Demon raised their hand for other reasons, such as when the players "vote" on what to order for dinner, or when the players raise their hand to exile a Traveller.
- If the Demon changes players after the original Demon voted but before the Flowergirl wakes to learn their information, the Flowergirl detects the original Demon.
- If there are two (or more!) Demons, even dead Demons, the Flowergirl detects if any of them voted. If even one Demon voted, the Flowergirl learns a "yes".

## How to Run

Each dawn, mark the Flowergirl with the **DEMON NOT VOTED** reminder, and remove the **DEMON VOTED** reminder, if any.

Each day, if the Demon votes for any execution, replace the **DEMON NOT VOTED** reminder with the **DEMON VOTED** reminder.

Each night except the first, wake the Flowergirl. If the Flowergirl is marked **DEMON NOT VOTED**, shake your head no. If the Flowergirl is marked **DEMON VOTED**, nod your head yes.
Then, put the Flowergirl to sleep.

If you forget whether the Demon voted or not, wake the Demon at night and ask by showing them the **DID YOU VOTE TODAY?** info token. They must answer honestly, then go to sleep.

## Examples

- There was one nomination today. Lots of players voted and the player was executed, but the Demon did not vote. That night, the Flowergirl learns a "no".
- There were three nominations today. The Demon voted during the second nomination. Nobody was executed. That night, the Flowergirl learns a "yes".
- There were no nominations today. A Traveller was exiled, and all players raised their hand to support the exile. That night, the Flowergirl learns a "no" because supporting an exile is not voting.
