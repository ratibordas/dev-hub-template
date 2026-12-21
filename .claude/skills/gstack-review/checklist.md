# gstack /review · selected checks

Verbatim excerpts from review/checklist.md at 2b1d8424aa1de6517af94a8dcc86b915be820658, lines 41–47, 63–66, 80–85. See LICENSE.

**Before reporting `No issues found.` / `status: clean` on a non-trivial diff**, explicitly verify four high-signal regression classes against the actual diff and surrounding callers:
1. **Sentinel & edge types:** language sentinels and empty/special values (`Ellipsis`/`...`, `Symbol`, `None`/`null`/`undefined` vs falsy).
2. **Side-effect & monkeypatch contracts:** mutated globals/env (`process.env`), module-attribute lookups vs bound imports, and preserved default kwargs/options.
3. **Call-ordering invariants:** required side effects, callbacks, or hooks firing in the right order relative to early returns or thrown errors.
4. **Unintended guard-clause broadening:** existing branch/guard conditions widened or narrowed beyond the task's scope.

Report only concrete defects demonstrated by the diff and callers — never pad with speculative nits; `status: clean` is right once these checks pass.
#### Race Conditions & Concurrency
- Read-check-write without uniqueness constraint or catch duplicate key error and retry (e.g., `where(hash:).first` then `save!` without handling concurrent insert)
- find-or-create without unique DB index — concurrent calls can create duplicates
- Status transitions that don't use atomic `WHERE old_status = ? UPDATE SET new_status` — concurrent updates can skip or double-apply transitions
#### Enum & Value Completeness
When the diff introduces a new enum value, status string, tier name, or type constant, or loosens what an input accepts (a new MIME type, extension or flag, or a widened validator/parser/guard):
- **Trace it through every consumer.** Read (don't just grep — READ) each file that switches on, filters by, or displays that value. If any consumer doesn't handle the new value, flag it. Common miss: adding a value to the frontend dropdown but the backend model/compute method doesn't persist it.
- **Check allowlists/filter arrays.** Search for arrays or `%w[]` lists containing sibling values (e.g., if adding "revise" to tiers, find every `%w[quick lfg mega]` and verify "revise" is included where needed).
- **Check `case`/`if-elsif` chains.** If existing code branches on the enum, does the new value fall through to a wrong default?
- **Loosened acceptance breaks unchanged consumers.** Grep every consumer of the same field and confirm each handles the newly accepted shape; the broken code is usually outside the diff.
