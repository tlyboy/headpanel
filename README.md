# Headpanel

🌐 A modern Headscale admin console

- **Nodes** — approve, reject, rename, tag, annotate, set a location and delete,
  with search and filters. Each node's LAN address and OS are shown when the panel
  can read Headscale's database.
- **Subnet routes** — approve or revoke advertised routes, and choose which node
  serves a prefix when several advertise the same one.
- **Pre-auth keys** — issue, expire and delete keys; each comes with a
  ready-to-paste install command for the target machine.
- **Tags** — a tag is a group: devices with the same tag reach each other, and
  a device can join several tags. Click a device's tags in the list to change
  them, or select several devices first to change them all at once. Tags live in
  a policy baseline file, so rules you write by hand sit next to them.
- **Audit log** — every panel action, searchable, filterable and banded by what
  the action does.
- **Overview** — online nodes, subnet coverage, pending approvals, valid keys,
  and a 3D view of the network. Devices are zoned by the location you set, then by
  LAN subnet, and shaped by the OS they report. Pan and zoom by mouse or keyboard.
  Filter by tag: selecting several shows only the devices with all of them, and
  the filter stays in the URL so you can share it.
- **English and 简体中文.**

## Install

### Requirements

- Node.js 26
- pnpm
- A reachable Headscale server and API key

### Configuration

Copy [.env.example](.env.example) to `.env.local` and fill in your values.
See the [deployment guide](docs/deployment.md#4-install-nodejs-26-and-headpanel)
for an API-only configuration example.

```bash
pnpm install
```

## Usage

### Development

```bash
pnpm dev
```

### Build

```bash
pnpm build
```

### Production deployment

Follow the [deployment guide](docs/deployment.md) to configure Headscale,
install the Headpanel systemd service, and set up HTTPS.

## License

[MIT](https://opensource.org/licenses/MIT) © tlyboy
