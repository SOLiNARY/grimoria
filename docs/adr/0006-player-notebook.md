# 0006. Keep the player notebook separate from the Grimoire

Accepted for the Trouble Brewing Town Square in #39.

The Storyteller's game contains the actual characters, reminders, poison targets and private decisions. A player reasoning from conversations should reach the same conclusions on a device with an empty Storyteller save as on a device holding the game.

The notebook has its own clockwise roster, starting token, observations and reports. Its inference function accepts only this notebook. Each conclusion points to the entries that produced it. Entries keep both the round an ability acted and the round the player heard the report. Replaying a previous round shows only what the player had learned by then. Stronger poison leads require independent evidence. A claim, a guess or a failed public ability alone cannot prove alignment.

The composition root injects a storage port under a separate key, `pg.intel.tb.v1`. Each write validates the notebook and checks its revision. Only a successful write becomes the current notebook. The private tool has its own header and does not subscribe to the host game. Each player should use their own browser profile or device for private notes.
