# Reliable change checks

The hub must account for shell edits, SQL migrations, actual TypeScript configuration and consumers of local packages. It must distinguish successful checks from missing evidence and requested reviews.

Scope is GitHub issues 1–10 in ratibordas/dev-hub-template. The owner approved all ten tasks and their blocking relationships. The approved baseline is efd5f8b. Risk is Red because this changes automatic execution and review decisions. Project commands continue through the existing isolated runner. No host database or arbitrary package script is used.
