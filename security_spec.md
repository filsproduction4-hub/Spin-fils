# Security Specification — Spin Fils (Étape 1)

## 1. Data Invariants

1. **Identity Ownership (`users/{userId}`)**: A wallet document can only be read or created by the authenticated user whose `request.auth.uid == userId` and who holds a verified identity (`email_verified == true` for Google or verified `phone_number` for Phone Auth).
2. **One-Time Demo Grant**: On `create` in `users/{userId}`, `toursDisponibles` MUST equal `2`, `argentGagne` MUST equal `0`, `pointsFils` MUST equal `0`, and `demoSpinsGranted` MUST equal `true`.
3. **Immutable Wallet Balances (Étape 1)**: Client updates to `users/{userId}` can ONLY modify `displayName` and `updatedAt`. Financial balances (`argentGagne`, `pointsFils`, `toursDisponibles`), `demoSpinsGranted`, `uid`, `authProvider`, `phoneNumber`, and `createdAt` are strictly immutable from the client so reconnecting or updating profile can NEVER re-grant the 2 demo spins.
4. **One Phone Number = One Account (`phoneAccounts/{phoneKey}`)**: A phone lock document is immutable once created (`update` and `delete` forbidden), must match the authenticated user's `uid` and verified `request.auth.token.phone_number`, and guarantees a phone number cannot be bound to a second account.
5. **PII Isolation & No Blanket Reads**: No `list` queries are allowed on `users` or `phoneAccounts`. `get` on `users/{userId}` is strictly limited to the owner.

## 2. The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)

1. **Unauthenticated Read**: Read `/users/user_abc` with `auth = null`.
2. **Cross-User Wallet Read (PII Leak)**: Read `/users/user_victim` while authenticated as `user_attacker`.
3. **Collection Scrape (`list`)**: List `/users` or `/phoneAccounts` while authenticated.
4. **Extra Demo Spins Injection on Create**: Create `/users/user_attacker` with `toursDisponibles: 4` (or `100`) instead of `2`.
5. **Free Money Injection on Create**: Create `/users/user_attacker` with `argentGagne: 50000` instead of `0`.
6. **Points Injection on Create**: Create `/users/user_attacker` with `pointsFils: 999` instead of `0`.
7. **Shadow Field Injection on Create**: Create `/users/user_attacker` with extra ghost field `isAdmin: true` or `role: "admin"`.
8. **Spoofed UID on Create**: Create `/users/user_attacker` with `uid: "user_victim"`.
9. **Unverified Email Spoof**: Create `/users/user_unverified` with `email_verified: false` and no `phone_number`.
10. **Re-Grant Demo Spins on Update**: Update `/users/user_attacker` setting `toursDisponibles: 4` or `demoSpinsGranted: false`.
11. **Client Timestamp Forgery**: Create `/users/user_attacker` with `createdAt` set to a past client timestamp instead of `request.time`.
12. **Phone Account Hijack / Overwrite**: Update or delete `/phoneAccounts/p_2250701020304`, or create it with a `phoneNumber` different from `request.auth.token.phone_number`.
