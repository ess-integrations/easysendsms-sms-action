# easysendsms SMS for GitHub Actions

Send SMS notifications from CI/CD workflows, monitor your SMS credit balance, and interpret delivery receipts using the [easysendsms REST API](https://www.easysendsms.com/rest-api). Use the Action for build failures, deployment alerts, scheduled maintenance notifications and operational monitoring.

This open-source Action is free to use. Your messaging is charged against your existing easysendsms account credits according to your plan and destinations. No additional Action subscription is required. See [easysendsms](https://www.easysendsms.com/) for account and service information.

## Get started

1. Create or sign in to your [easysendsms account](https://my.easysendsms.app/), ensure you have credits and generate a REST API key under Account → Settings → REST API.
2. In your GitHub repository, open **Settings → Secrets and variables → Actions**, then add repository or environment secrets `EASYSENDSMS_API_KEY` and `EASYSENDSMS_TO` (an authorized recipient number in international format). Optionally store your approved sender as `EASYSENDSMS_FROM`.
3. Create `.github/workflows/sms.yml` with the following content. Run it manually from the Actions tab. The workflow sends a real SMS and consumes credits.

```yaml
name: Send an SMS
on: workflow_dispatch
permissions: {}
jobs:
  notify:
    runs-on: ubuntu-latest
    timeout-minutes: 2
    steps:
      - name: Send notification
        id: sms
        uses: ess-integrations/easysendsms-sms-action@v1.0.0
        with:
          api-key: ${{ secrets.EASYSENDSMS_API_KEY }}
          from: ${{ secrets.EASYSENDSMS_FROM }}
          to: ${{ secrets.EASYSENDSMS_TO }}
          message: 'A manual GitHub Actions notification.'
```

Use a sender ID authorized for your route and destination. Some networks require prior registration, restrict alphanumeric senders or replace sender IDs. The Action does not bypass those restrictions.

For production workflows, pin the `uses:` reference to the full commit SHA associated with the audited release rather than a mutable tag. The release page identifies the corresponding commit.

## Common workflows

### Alert on a failed build

Place this step after your build or test steps in a **trusted** workflow (e.g. a push to a protected branch). It runs only if a previous step failed:

```yaml
- name: SMS on build failure
  if: ${{ failure() }}
  uses: ess-integrations/easysendsms-sms-action@v1.0.0
  with:
    api-key: ${{ secrets.EASYSENDSMS_API_KEY }}
    from: ${{ secrets.EASYSENDSMS_FROM }}
    to: ${{ secrets.EASYSENDSMS_TO }}
    message: 'Build failed: ${{ github.repository }} / run ${{ github.run_id }}'
```

### Check SMS credits

```yaml
- name: Check balance
  id: credits
  uses: ess-integrations/easysendsms-sms-action@v1.0.0
  with:
    operation: balance
    api-key: ${{ secrets.EASYSENDSMS_API_KEY }}
```

Read `${{ steps.credits.outputs.balance }}` in a later step; treat balance as sensitive account information. The documented balance rate limit is two requests per minute per account/IP, so avoid scheduling parallel checks. On HTTP 429, wait at least 60 seconds before another balance request.

### Delivery status (DLR)

The REST submission response confirms acceptance, **not delivery**. The documented public REST v1 API does not include a message-status polling endpoint. easysendsms sends asynchronous delivery-report webhooks instead. A GitHub runner is temporary and is not a public webhook receiver.

Configure your own persistent HTTPS receiver using the [easysendsms DLR documentation](https://www.easysendsms.com/dlr-api). Validate the callback source using controls agreed with support, retain `sms_id` and the original URL-encoded body securely, deduplicate callbacks, and trigger a trusted GitHub workflow only after validation. Do not expose a GitHub token or callback secret to the public. The Action interprets an already-received DLR; it neither hosts the receiver nor independently authenticates the callback. Avoid placing raw phone numbers or webhook bodies in a public dispatch event or logs.

Example step with synthetic, non-sensitive data to illustrate the operation:

```yaml
- name: Interpret delivery receipt
  id: dlr
  uses: ess-integrations/easysendsms-sms-action@v1.0.0
  with:
    operation: delivery-status
    message-id: '69991a73-a560-429f-9c5a-3251dc1522bb'
    delivery-receipt: 'sms_id=69991a73-a560-429f-9c5a-3251dc1522bb&response=DELIVRD'
```

Pass the real expected ID and a securely obtained receipt in production. `DELIVRD` means reported delivered, `EXPIRED` means expired, and `UNDELIV` means reported undelivered. The receipt must match the expected ID. No API key or network request is needed for this operation. The Action reports the result without automatically failing on negative delivery status; your workflow decides how to respond.

## Inputs

| Input | Default | Description |
|---|---|---|
| `operation` | `send` | `send`, `balance`, or `delivery-status`. |
| `api-key` | — | REST API key, required for `send` and `balance`. Use a GitHub secret. |
| `from` | — | Required for send. Approved sender ID: up to 11 ASCII alphanumeric characters or 15 digits, optionally prefixed by `+` for numeric IDs. |
| `to` | — | Required for send. One or up to 30 comma-separated international numbers, 5–15 digits; leading `+` is normalized, duplicates removed. No `00` prefix. |
| `message` | — | Required for send. Nonempty SMS text, at most 5 parts using the selected encoding. |
| `encoding` | `auto` | Auto-select GSM 3.38 or Unicode; `gsm` validates GSM characters; `unicode` forces Unicode. GSM extension characters and UTF-16 units count toward limits. |
| `timeout-seconds` | `20` | HTTP request timeout, integer 1–60. |
| `delivery-receipt` | — | URL-encoded callback body from your trusted receiver, required for `delivery-status`. |
| `message-id` | — | Expected SMS UUID for `delivery-status`. |

The Action sends one REST request per send operation. It does not run campaigns or automatically retry. Unicode and concatenated messages may consume multiple credits.

## Outputs

| Output | Operation | Meaning |
|---|---|---|
| `status` | All | `submitted`, `partial`, `rejected`, `unknown`, `ok`, `delivered`, `expired`, `undelivered`, or `failed`. |
| `message-ids` | Send | JSON array of accepted SMS UUIDs. |
| `message-id` | Send / DLR | First accepted UUID or correlated receipt UUID. |
| `accepted-count` | Send | Confirmed accepted messages. |
| `failed-count` | Send | Explicit per-recipient errors returned by the API. |
| `unknown-count` | Send | Recipients whose outcome was not confirmed by a recognized response. |
| `error-codes` | Send / API errors | JSON array of documented-format numeric error codes, if known. |
| `balance` | Balance | Remaining SMS credits. |
| `delivery-code` | DLR | `DELIVRD`, `EXPIRED`, or `UNDELIV`. |

Partial failures fail the step while preserving known IDs and counts for subsequent steps guarded with `always()` or `failure()`. Generic errors can occur after partial processing and are marked unknown. Never assume an unknown result means no SMS was sent. No raw API responses, recipients, message text or API keys are emitted as outputs.

## Troubleshooting and security

- `4003` / HTTP 401: check whether the key is active and stored correctly; rotate exposed keys.
- `4004` / HTTP 403: verify IP authorization. Hosted GitHub runners may use varying outbound addresses; use an approved self-hosted runner if you require fixed egress.
- `4015` / HTTP 402: check your account credits.
- `4012` or `4014`: check destination number and sender authorization.
- HTTP 429: honor the API's rate limits. Use the dashboard to confirm status before repeating a send.
- HTTP 500/503, timeouts, malformed or incomplete responses: consult the dashboard before any resubmission; duplicate SMS may incur extra charges.
- Use GitHub Actions secrets for credentials and recipient numbers. Do not print the raw outputs of the API or DLR receiver. The Action fixes the API URL, prohibits HTTP redirects, uses TLS, suppresses raw error payloads, and never executes input as shell code.
- Use trusted workflow triggers and least-privilege token permissions. Do not pass secrets to workflows that execute code from untrusted forks or pull requests. Use consenting recipients only and comply with applicable SMS rules.
- No production credentials are required for development or CI. The runtime uses Node.js 24 and its built-in APIs, with no third-party packages or installation step. Self-hosted runners must support Node.js 24 JavaScript Actions.

## Development

Run `npm run check` and `npm test` using Node.js 24 or later. Tests mock REST responses and use synthetic callback data; they never send SMS. CI runs automatically on Linux and Windows. To test on macOS as well, manually run the CI workflow with its `include_macos` option enabled; GitHub-hosted macOS runner availability may vary. See [SECURITY.md](SECURITY.md) for private security reporting.

## Support and links

- Website: [easysendsms.com](https://www.easysendsms.com/)
- Official REST API: [Documentation](https://www.easysendsms.com/rest-api)
- Delivery reports: [Webhook documentation](https://www.easysendsms.com/dlr-api)
- Developer contact and support: [support@easysendsms.com](mailto:support@easysendsms.com)
- License: [MIT](LICENSE)
