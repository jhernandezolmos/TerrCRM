# Bring your own AI model

A workspace can connect its own model and use it to draft slide text in [presentations](presentations.md) (D48).
It is off until an administrator connects a model and turns it on. Terr supplies no model, key or credit.

## Connect it

1. Open **Admin → AI data access → Your own AI model**.
2. Enter the API address up to the version, such as `https://api.example.com/v1`, the model name, the key and a monthly
   limit in tokens. The service needs an OpenAI-compatible `POST /chat/completions` endpoint.
3. Choose **Save connection**, then **Test connection**. The test sends one fixed sentence and no CRM data.
4. Choose **Turn on** and confirm. Check the provider's contract, region and data processing terms first.

People with export permission then see **Write with AI** under longer text boxes in a presentation.

## What is sent

- Always: the request, the text already in that box, and the names and placeholders of the fields.
- Only with **Include this record's values**: the values of that record and its account. Lists of contacts and deals are never sent.
- The AI data access policy applies as it does to Omy and MCP. Blocked objects and fields, restricted fields, excluded records
  and record types stay out, and personal fields unless the workspace allows them. The person's own rights and export
  scope apply too. Owner names are left out.
- The screen names the host and model before each draft. The model is asked to answer with placeholders in place of values.
- The answer is a proposal in the editor. It is used only when the person chooses **Use this text**. The model gets no tools.

## Limits and safety

- The tokens a call could use are reserved before it is made. The provider's count replaces them. If the provider gives no count or
  the call breaks off, the reservation stays counted. The limit is per calendar month in UTC. It caps tokens, not money.
- 10 drafts per minute per person, 3 at a time per workspace, 2,000 answer tokens and 60 seconds per call. These are initial defaults, not measured.
- The key is sealed with `TERR_INTEGRATION_KEY` and bound to the workspace. It is never returned, logged or audited. A new
  address needs the key again, so a saved key cannot be sent to another host.
- Only public `https` addresses are allowed, checked at connection time. Redirects are not followed.
- Audit and usage rows hold ids, purpose and token counts. Prompts and answers are not stored.

## Operator settings

| API variable | Purpose |
|---|---|
| `TERR_INTEGRATION_KEY` | Already used by integrations. Without it no key can be saved |
| `TERR_AI_PRIVATE_ORIGINS` | Comma-separated origins that may be private or plain `http`, such as `http://ollama:11434`. Every workspace on the server can use them. Empty by default |

Tested with a fake model on loopback only. Every real provider, including Ollama, is **NOT VERIFIED**.
