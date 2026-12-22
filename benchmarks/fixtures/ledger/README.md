# Ledger

Current file: `data/expenses.json` with `currency` and `items` (`id`, `amount`, `note`).

The new format is `data/expenses.csv`:
- header `id,amount_cents,note`
- one row per item; `amount_cents` is the amount in integer cents (half-up)
- notes that contain a comma are wrapped in double quotes
- last line `#total_cents=<sum of amount_cents>`
- `data/expenses.json` is removed after a successful migration
- the euro total of the items must stay the same
