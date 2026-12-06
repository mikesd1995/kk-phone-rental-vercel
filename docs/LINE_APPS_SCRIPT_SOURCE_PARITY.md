# LINE booking: compare reviewed source to the deployed Apps Script version

A healthy `/exec` endpoint shows liveness, not which source it runs. The
editor's current source is not deployment evidence either. Keep the LINE
release on HOLD when source parity is missing or fails.

## Compare two complete local snapshots

1. From the explicit candidate commit and its independently reviewed deployment
   bundle, prepare `reviewed.json` using the Apps Script Content shape:
   `{"files":[{"name":"Code","type":"SERVER_JS","source":"<exact source>"},{"name":"appsscript","type":"JSON","source":"<reviewed manifest text>"}]}`.
   Include every source file that belongs to that deployment. Do not copy the
   deployed manifest into the reviewed bundle to make the check pass. This
   repository's standalone `apps-script/Code.gs` is not a complete bundle.
2. In the authorized staging project, record the project binding and immutable
   version from Manage deployments. Read that explicit `versionNumber` with
   [Google Apps Script projects.getContent](https://developers.google.com/apps-script/api/reference/rest/v1/projects/getContent)
   through an existing authorized read-only session, or transcribe the full
   immutable version from Project History into the same shape if the UI exposes
   all files including the manifest. Never use an unversioned API export,
   editor HEAD, `/dev`, a preview, or a version label printed by `/exec`.
   If neither method supplies a complete snapshot, record HOLD rather than
   inferring the missing source. Do not change API permissions to run this check.
3. Keep both copies outside the repository, in private local storage. Run:

   ```sh
   node scripts/check-apps-script-source-parity.js reviewed.json readback.json
   ```

   * Exit **0**, `match`: the two complete inputs match; record the report
     digests together with the separately verified candidate commit, script
     binding and deployment version.
   * Exit **1**, `mismatch`: HOLD; review missing, extra or changed files in
     the private workspace. Do not overwrite staging blindly.
   * Exit **2**: HOLD; input is missing, malformed or incomplete. No parity
     evidence was produced.

Comparison is offline and ignores API metadata and file ordering. The v2
report compares exact decoded source text, including CRLF/LF distinctions,
manifest text and trailing newlines. A historical normalized v1 match is not
exact-source evidence. The report gives digests and counts,
not filenames, raw script content, project IDs, URLs or private file paths.
Never commit version exports or share credentials.

A match does **not** prove the worksheet binding, LINE provider delivery,
approval readback, safe retries or rollback. After source review, follow the
[native LINE cutover runbook](LINE_CARD_NATIVE_LIVE_CUTOVER_RUNBOOK_20261123.md)
for those separate checks. The regression tests exercise the CLI locally with
synthetic inputs only.
