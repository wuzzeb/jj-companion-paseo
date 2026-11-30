---
name: release-jj-companion
description:
  Prepare a jj Companion npm release in this repository by bumping the package version, pushing the
  release commit and tag with Jujutsu, and drafting a GitHub Release for the maintainer.
---

# Prepare a jj Companion release

Use this skill when asked to prepare a release of `paseo-jj-companion`. The agent prepares the
draft. The maintainer reviews it and clicks **Publish release** on GitHub, which starts npm
publishing.

1. Inspect the working copy and release history with `jj`. Base the release on the intended revision
   of `main` and keep unrelated working-copy changes out of it. Use the requested version, or choose
   the next patch version for a routine release. Check npm and GitHub for the chosen version and tag
   before pushing. If resuming, verify any existing commit, tag, or draft matches the intended
   release before reusing it.
2. Update `package.json` and review the version-only diff. Describe the change as
   `chore: release v<VERSION>`. Advance `main` to that commit, create the matching tag with
   `jj tag set v<VERSION> -r main`, and push both with
   `jj git push --remote origin --bookmark main --tag v<VERSION>`. Keep existing release tags fixed.
3. Review the changes since the previous release tag with `jj log` and `jj diff`. Write a short,
   user-facing changelog to a temporary file. Use `gh` to create and verify the draft, with the
   selected tag in `tag` and the notes path in `release_notes`.

   ```bash
   gh release create "$tag" --repo wuzzeb/jj-companion-paseo \
     --draft --verify-tag --title "jj Companion $tag" --notes-file "$release_notes"
   gh release view "$tag" --repo wuzzeb/jj-companion-paseo --json isDraft,tagName,url
   ```

   Add `--prerelease` for a prerelease version.

4. Check the **Checks** workflow on the pushed release commit. Report the version, commit, CI
   result, and draft link to the maintainer. Ask them to review the changelog and publish the draft
   when ready. Leave the release in draft status.

[Publish to npm](../../../.github/workflows/publish.yml) starts when the GitHub Release is
published. It runs Checks, validates the tag against `package.json`, checks the packed artifact, and
uses npm trusted publishing. Stable versions use `latest` and prereleases use `next`. If publishing
fails for a transient reason, rerun the failed Actions job. A code change after tagging needs a new
version and tag.
