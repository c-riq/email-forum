# Email forum

A forum for groups of organisations, such as the states parties to a treaty, a coalition of NGOs, a network of research institutions or a federation of labour unions. Its members are organisations, not people: they post statements, replies, polls and votes by email, from their organisation's own mail. Every post shows which organisation sent it, and anyone can check that without trusting the forum.

Forums running this software:

- [TPNW forum](https://tpnw.globalcoordination.org/): states and NGOs around the Treaty on the Prohibition of Nuclear Weapons
- [AI Dialogue forum](https://ai-dialogue.globalcoordination.org/): the Global Dialogue on AI Governance
- [United Civil Society](https://forum.unitedcivilsociety.org/): public statements by civil society organisations

## How it works

- **A post is an email.** The forum writes the text, and the member sends it from their usual mail client to the forum address. There are no accounts and nothing to install.
- **The organisation's mail server signs it.** Most mail servers sign outgoing mail with DKIM and publish the public key in DNS under the organisation's domain. The signature covers the sender, the forum address and the body.
- **The reader's browser checks it.** The forum publishes each email as it arrived, without the headers the signature does not cover. The browser fetches the key over DNS-over-HTTPS and verifies the signature itself, so the forum cannot alter or invent a post. The raw email is linked under each post.
- **A registry says who is who.** Each forum lists its organisations, their mail domains with the source for each, and their groups, such as states parties, observers or NGOs. An organisation can name representatives, who may post from a personal mailbox, where DKIM proves the exact address. It then posts through them alone.
- **Statements have a fixed format.** The body is a [Stated](https://www.npmjs.com/package/stated-protocol) statement: author, domain, time, tags and content, for messages, replies, polls and votes. Replies and votes refer to a statement by its hash. [docs/statement-extraction.md](docs/statement-extraction.md) specifies how a statement is read from an email.
- **One vote per organisation.** The latest counts, and it must be signed before the deadline, by the time in the DKIM signature. Tallies follow the group filter.
- **Documents by hash.** PDFs are uploaded through the forum and listed in a statement by their SHA-256. A file is published only once a signed statement lists it.

A post is shown only if its signature verifies, covers `From`, `To` and the whole body, has the forum address in `To`, and comes from a registry domain or a registered representative of the organisation named as author. It disappears once the organisation removes the key from DNS.

## Running a forum

The software is the same for every forum. Each forum is an instance, held as data in `config/instances/<id>/`:

- `forum.json`: address, domain, texts, groups and AWS names
- `registry.json`: organisations, domains, keys and representatives
- `logo.png`, and on Gmail `apps_script/Config.gs`

`config/` is gitignored and kept in a repo of its own. `examples/example/` is a fictional instance for development and tests.

Each instance runs on AWS. An Apps Script forwards the mail of the forum address to a webhook, which keeps every email in a private bucket. It publishes the statements from registry senders to a public bucket, which also serves the forum through CloudFront. Terraform in `infra/` has one workspace per instance.

```bash
npm install && npm test && npm run build
cd forum_ui && npm run dev:mock     # the example instance with sample emails, no AWS

cd infra
terraform workspace new <id>        # one per instance, named like its directory
terraform apply                     # then put the upload_url output into forum.json
terraform output -raw api_key       # the webhook key for the Apps Script
cd .. && forum_ui/deploy.sh         # one build, deployed to every instance or to those named
```

Set up the Apps Script as in [email_webhook/apps_script/README.md](email_webhook/apps_script/README.md). `registry/lookup-domain.mjs <domain>` prints a registry entry for a domain, with its mail servers and DKIM keys.

Every change to the software reaches all instances at once, so it must keep reading their data and every email they have published. `npm test` checks each instance's data.
