# Roadmap

What's coming to BossMox, in plain words. Each theme is a [GitHub milestone](https://github.com/bossmox/bossmox/milestones), and each item is an issue you can follow or comment on. There are no dates: a release ships when its whole theme is done and tested on a real cluster.

Version numbers: fixes to a released version bump the last number; new features bump the middle one (0.2.x to 0.3.0). 1.0 is the first release called stable.

## Later, in no particular order

### [Addresses](https://github.com/bossmox/bossmox/milestone/2)

Changing addresses safely from BossMox, with a way back if the change cuts the connection.

- [Change a node's, BossMox's or a VM's address](https://github.com/bossmox/bossmox/issues/36)

### [Hardware and nodes](https://github.com/bossmox/bossmox/milestone/3)

More hardware a guest can use, and growing the cluster after setup.

- [USB passthrough](https://github.com/bossmox/bossmox/issues/37)

### [Releases and support](https://github.com/bossmox/bossmox/milestone/4)

How BossMox is delivered and supported.

- [Signed releases](https://github.com/bossmox/bossmox/issues/39)
- [An image for running BossMox on your own computer (VirtualBox, maybe Hyper-V)](https://github.com/bossmox/bossmox/issues/97)

Upgrading Ceph isn't on the roadmap at this time. A cluster that uses Ceph needs Ceph Squid (19.2) before it can upgrade to Proxmox VE 9; BossMox says so and stops, and Ceph is upgraded in Proxmox's own interface.

Patchable releases and a Help fix shipped in [0.3.6](https://github.com/bossmox/bossmox/releases/tag/v0.3.6-preview), runs that wait for HA after a restart, a bar for every wait and Help with topics in [0.3.5](https://github.com/bossmox/bossmox/releases/tag/v0.3.5-preview), Shut down everything, Add a node, Remove a node and Move a disk in [0.3.4](https://github.com/bossmox/bossmox/releases/tag/v0.3.4-preview), moves you can follow and one-node actions in [0.3.3](https://github.com/bossmox/bossmox/releases/tag/v0.3.3-preview), help, every option in BossMox and runs that show their progress in [0.3.2](https://github.com/bossmox/bossmox/releases/tag/v0.3.2-preview), VMs and containers side by side in [0.3.1](https://github.com/bossmox/bossmox/releases/tag/v0.3.1-preview), Proxmox upgrades (8 to 9) in [0.3.0](https://github.com/bossmox/bossmox/releases/tag/v0.3.0-preview), email alerts, the update guard and the sponsor link in [0.2.1](https://github.com/bossmox/bossmox/releases/tag/v0.2.1-preview), and cluster resilience in [0.2.0](https://github.com/bossmox/bossmox/releases/tag/v0.2.0-preview). Released work is in the [release notes](https://github.com/bossmox/bossmox/releases), and the reasoning behind each decision is in [docs/adr](docs/adr).
