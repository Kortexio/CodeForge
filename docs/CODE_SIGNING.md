# Code signing policy

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## Current status

Windows installers and portable builds published on [GitHub Releases](https://github.com/Kortexio/CodeForge/releases) are **unsigned**. Windows SmartScreen may show “Windows protected your PC” because the publisher is unknown.

The SignPath Foundation application is pending. After approval, Windows artifacts built by GitHub Actions from this repository will be submitted for signing. Each signing request needs approval from an approver listed below.

Until a signed release exists, compare the SHA-256 of the downloaded file with a hash you compute locally.

## What will be signed

After approval, the release pipeline will sign:

- `CodeForge.exe` and the Windows libraries built for the portable app
- `CodeForge-Setup-<version>-win32-x64.exe`

Third-party binaries included in the package keep the signature of their publisher, or stay unsigned if that publisher did not sign them. CodeForge does not re-sign those upstream files with the project certificate.

## Team roles

This project has one maintainer.

- Committers and reviewers: [Vitor Castro](https://github.com/Kortexio)
- Approvers: [Vitor Castro](https://github.com/Kortexio)

## Privacy

See the [privacy policy](PRIVACY.md).

## Verify a signed file

When signed builds ship, Windows file properties will show **SignPath Foundation** as the publisher. A valid signature means the file was produced from this repository’s automated build and has not changed since signing.
