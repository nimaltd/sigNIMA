# Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by
[SignPath Foundation](https://signpath.org).

sigNIMA's Windows installers, the `-setup.exe` and the `.msi`, are signed with that
certificate from the first release after SignPath Foundation accepted the project; the
releases before it are not signed. Each is built by GitHub Actions from the tagged source in
this repository, as [release.yml](.github/workflows/release.yml) says, and sent from there
to SignPath. Every signing is approved by hand. The macOS and Linux builds are not signed.

## Team roles

sigNIMA is written and kept by one person, who has each role:

- Committers and reviewers: [Nima Askari (nimaltd)](https://github.com/nimaltd)
- Approvers: [Nima Askari (nimaltd)](https://github.com/nimaltd)

A change from anyone else comes as a pull request, and is reviewed before it is merged.

## Privacy policy

sigNIMA sends nothing about you, or about what you do with it, to anyone. It connects to the
analyzers you plug in, and nothing else.

The one exception: when it starts, it asks GitHub's API whether a newer sigNIMA is out
(`https://api.github.com/repos/nimaltd/sigNIMA/releases/latest`). The request carries
nothing of yours but what any web request does: your IP address, which GitHub sees, under
[GitHub's privacy
statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement).
Turn it off in Settings: "Look on GitHub for a new version when sigNIMA starts".

With the same setting on, it also reads the list of
[sigNIMA-addon](https://github.com/nimaltd/sigNIMA-addon)'s protocols
(`https://raw.githubusercontent.com/nimaltd/sigNIMA-addon/main/index.json`), to say when
there are new ones. Decode > Protocols reads it, and fetches the protocols you install, when
you open it.
