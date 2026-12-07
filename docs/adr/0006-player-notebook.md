# 0006. Keep the player notebook separate from the Grimoire

Accepted for the Trouble Brewing Town Square in #39.

The Storyteller's game contains the actual characters, reminders, poison targets and private decisions. A player reasoning from conversations should reach the same conclusions on a device with an empty Storyteller save as on a device holding the game.

The notebook has its own clockwise roster, starting token, observations and reports. Its inference function accepts only this notebook. Each conclusion points to the entries that produced it. Entries keep both the round an ability acted and the round the player heard the report. A new night report updates the speaker’s current claim when first disclosed. Retelling a previously disclosed wake preserves any later retraction. Deductions about the result use its ability night. Replaying a previous round shows only what the player had learned by then. A claim, a guess or a failed public ability alone cannot prove alignment.

Poison candidates compete within the night of the ability, including events on the following day. A recorded personal Poisoner choice is the strongest evidence. Witnessed events and fixed setup facts carry more weight than another player's character reading. A role claim alone is weaker. The comparison retains equal leaders and links the dated entries behind each candidate. Facts that only contradict a result together count as one comparison. An independent reading can strengthen it. Repeating the same account adds no weight. A failed Virgin nomination by a player shown a Townsfolk token has claim-level weight because the nominator may be the Drunk. An ordinary bluff can explain a Chef or Empath number that differs from public claims, so this discrepancy alone leaves the seats and poison ranking open.

The composition root injects a storage port under a separate key, `pg.intel.tb.v1`. Each write validates the notebook and checks its revision. Only a successful write becomes the current notebook. The private tool has its own header and does not subscribe to the host game. Each player should use their own browser profile or device for private notes.
