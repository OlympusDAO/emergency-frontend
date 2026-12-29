# Emergency Shutdown Dashboard

Technical documentation for the Emergency Shutdown Dashboard — a React frontend that allows authorized Safe multisig signers to propose emergency shutdown transactions for the Olympus protocol.

## Table of Contents

- [Setup](#setup)
- [Architecture Overview](#architecture-overview)
- [Codegen](#codegen)
- [Generated Files](#generated-files)
- [Wagmi & Providers](#wagmi--providers)
- [Hooks](#hooks)
- [Utils](#utils)
- [Components](#components)
- [Access Control](#access-control)
- [Safe Transaction Flow](#safe-transaction-flow)
- [Batch Flow](#batch-flow)
- [Environment Variables](#environment-variables)
- [Known Limitations](#known-limitations)

---

## Setup

### Prerequisites

- Node.js 24+
- pnpm 11.25.0+
- A WalletConnect Cloud project ID (from [cloud.walletconnect.com](https://cloud.walletconnect.com))
- A Safe Transaction Service API key (from [safe.global](https://safe.global) → Developer Portal → API Keys)

### Installation

```bash
pnpm install
```

### Environment

Copy the example env file and fill in your keys:

```bash
cp .env.example .env
```

Required variables:

| Variable | Description |
|----------|-------------|
| `VITE_WALLETCONNECT_PROJECT_ID` | WalletConnect Cloud project ID for RainbowKit |
| `VITE_OLYMPUS_SAFE_API_KEY` | Safe Transaction Service API key |

### Running codegen

The frontend depends on files generated from the `olympus-v3` repository. They are committed, so a fresh clone builds without this step. Run codegen when the config, ABIs or token addresses change in `olympus-v3`:

```bash
pnpm codegen:emergency
pnpm lint
pnpm test
```

`pnpm lint` formats the generated files, which otherwise fail the CI lint check. Codegen fetches `emergency-config.json`, `emergency-abis.json` and `env.json` from GitHub and generates TypeScript files into `src/generated/emergency/`. See [Codegen](#codegen) for details.

`pnpm test` fails if a component needs an ABI that the app does not know. See [New ABI keys](#new-abi-keys).

### Development

```bash
pnpm dev
```

Serves the app at `http://localhost:5173/`.

### Production build

```bash
pnpm build
pnpm preview
```

### Tests

```bash
pnpm test
```

Runs Vitest once in a jsdom environment (`vitest.config.ts`). It picks up `src/**/*.test.{ts,tsx}`. The tests in `batch-submission.test.tsx` cover the [batch flow](#batch-flow), the [pre-signing check](#checkshutdownscomponents-chainid), partly disabled components, the CCIP route status, [pending proposals and the queue position](#queue-position) and the Yield Repurchase Facility calldata. The tests in `utils/buildTransactions.test.ts` build the shutdown calls of every component on every chain where it is available. wagmi and the Safe SDKs are mocked, so the tests need no wallet, network or API key.

---

## Architecture Overview

```
┌─────────────────────────────────────────────────────┐
│  olympus-v3 repo (GitHub)                           │
│  emergency-config.json + emergency-abis.json        │
│  + src/scripts/env.json                             │
└──────────────────┬──────────────────────────────────┘
                   │  pnpm codegen:emergency
                   ▼
┌─────────────────────────────────────────────────────┐
│  src/generated/emergency/                           │
│  types.ts, components.ts, addresses.ts, index.ts,   │
│  abis/*.json                                        │
└──────────────────┬──────────────────────────────────┘
                   │  imported by
                   ▼
┌─────────────────────────────────────────────────────┐
│  src/views/EmergencyShutdown/                       │
│  hooks/ → on-chain reads + Safe API                 │
│  utils/ → call building, checks, Safe SDK helpers   │
│  components/ → UI cards, modals, batch bar          │
│  index.tsx → main page with access gating           │
└─────────────────────────────────────────────────────┘
```

The frontend is a single-page app with one route (`/`); any other path redirects to it. The data pipeline is:

1. **Codegen** fetches config, ABIs and token addresses from the `olympus-v3` repo and generates TypeScript files
2. **Hooks** read on-chain contract state (via wagmi) and Safe multisig info (via Safe API Kit)
3. **Components** render the dashboard UI and handle shutdown proposal flow

---

## Codegen

**Script**: `scripts/emergency-codegen.ts`
**Command**: `pnpm codegen:emergency`

The codegen script fetches three JSON files from the `olympus-v3` repository:

| File | Description |
|------|-------------|
| `emergency-config.json` | Components, chains, contract addresses, shutdown calls |
| `emergency-abis.json` | Minimal ABIs for each contract (only emergency-relevant functions) |
| `src/scripts/env.json` | Token addresses for the `external.tokens.*` env keys that components use |

It then generates TypeScript files into `src/generated/emergency/`.

Codegen throws if `env.json` has no valid address for a token that a component uses on one of its chains.

### Excluded components

Codegen leaves out every component that uses a function in `EXCLUDED_FUNCTIONS`. The match is on the function, because upstream can keep the ID of a component when it replaces its calls.

| Function | Reason |
|----------|--------|
| `withdrawLiquidity` | Withdraws the liquidity of the CCIP pool on Sepolia (`ccip-token-pool-sepolia`). An emergency only needs the routes to stop. On mainnet, `ccip-token-pool-mainnet` does that with `CCIPTokenPoolConfig.disableAllChains` |

### Source URLs

All three files come from the `master` branch of `OlympusDAO/olympus-v3`:

```
https://raw.githubusercontent.com/OlympusDAO/olympus-v3/master/documentation/emergency/emergency-config.json
https://raw.githubusercontent.com/OlympusDAO/olympus-v3/master/documentation/emergency/emergency-abis.json
https://raw.githubusercontent.com/OlympusDAO/olympus-v3/master/src/scripts/env.json
```

### What the codegen produces

The script generates 4 TypeScript files and 13 ABI JSON files. The TypeScript files start with a "DO NOT EDIT" comment. The JSON files have no such comment, but do not edit them either.

### New ABI keys

Codegen does not register new ABIs in the app. If a shutdown call uses a new ABI key, add it to `ABI_MAP` in `src/views/EmergencyShutdown/utils/buildTransactions.ts`. Without it, the proposal fails with `Unknown ABI key`.

To show the status of such a call, also add a check to `getDefaultStatusCheck` in `hooks/useComponentStatus.ts`. If the component has a `statusCheck` with a new ABI key, add the key to `ABI_MAP` in that file instead.

---

## Generated Files

```
src/generated/emergency/
├── types.ts           # TypeScript types
├── components.ts      # EMERGENCY_COMPONENTS array
├── addresses.ts       # EMERGENCY_ADDRESSES + chain ID/name mappings
├── abis/              # Individual ABI JSON files
│   ├── bond_manager.json
│   ├── ccip_lock_release_pool.json
│   ├── ccip_token_pool_config.json
│   ├── cooler_v2.json
│   ├── cross_chain_bridge.json
│   ├── emergency.json
│   ├── emission_manager.json
│   ├── heart.json
│   ├── mintr.json
│   ├── periphery_enabler.json
│   ├── reserve_migrator.json
│   ├── trsry.json
│   └── yield_repurchase_facility.json
└── index.ts           # Barrel exports + ABI re-exports
```

### `types.ts`

Defines the core types used throughout the app:

- `ChainId` — union of supported chain IDs: `1 | 10 | 42161 | 8453 | 80094 | 11155111`
- `ChainName` — `"mainnet" | "optimism" | "arbitrum" | "base" | "berachain" | "sepolia"`
- `MultisigOwner` — `"emergency" | "dao"`
- `EmergencyComponent` — full component definition including calls, criteria, severity and an optional `statusCheck`
- `EmergencyCall` — individual contract call with ABI key, function name, args
- `ChainAddresses` — contract, multisig and token addresses per chain

### `components.ts`

Exports `EMERGENCY_COMPONENTS` — a readonly array of the 20 emergency components that the dashboard offers. Each component defines:

- Which chains it's available on (`availableOn`)
- Which multisig owns it (`owner`: `"emergency"` or `"dao"`)
- The contract calls to execute for shutdown (`calls`)
- Optionally, which on-chain read gives its status (`statusCheck`)
- Shutdown criteria (shown in the UI) and post-shutdown steps (not shown yet)

### `addresses.ts`

Exports:

- `EMERGENCY_ADDRESSES` — contract, multisig and token addresses keyed by chain ID. `tokens` holds only the tokens that components use on that chain
- `CHAIN_ID_TO_NAME` / `CHAIN_NAME_TO_ID` — bidirectional chain mappings

### `abis/`

Each JSON file contains a minimal ABI array with only the functions relevant to emergency operations (shutdown, disable, status checks). These are imported as JSON and re-exported from `index.ts` as constants (e.g., `emergencyAbi`, `coolerV2Abi`).

---

## Wagmi & Providers

**Config**: `src/config/wagmi.ts`

Uses RainbowKit's `getDefaultConfig` with 6 supported chains:

| Chain | ID | Notes |
|-------|----|-------|
| Mainnet | 1 | Primary chain |
| Arbitrum | 42161 | |
| Base | 8453 | |
| Berachain | 80094 | Custom chain definition via `defineChain()` |
| Optimism | 10 | |
| Sepolia | 11155111 | Testnet |

**Provider stack** (in `src/main.tsx`):

```
WagmiProvider → QueryClientProvider → RainbowKitProvider → BrowserRouter → App
```

Plus a `<Toaster />` from sonner for toast notifications.

---

## Hooks

All hooks are in `src/views/EmergencyShutdown/hooks/`.

### `useIsSafeSigner`

Checks whether the connected wallet is a signer on the Emergency and/or DAO multisigs.

**How it works**:
1. Reads the owners of the Emergency MS and the DAO MS from two sources at once: `getOwners()` on-chain and `apiKit.getSafeInfo(safeAddress)`
2. Uses whichever source answers first, so an outage of one does not lock signers out
3. Checks if the connected address is in the owners

If both sources fail, or neither answers within 10 seconds, the Safe is listed in `uncheckedSafes`. An address with no contract on the current chain has no signers, unless the Safe API returns owners for it.

**Returns**:
```ts
{
  isEmergencySigner: boolean;
  isDaoSigner: boolean;
  uncheckedSafes: ("emergency" | "dao")[];
  isLoading: boolean;
  retry: () => void; // reads the unchecked Safes again
}
```

**Caching**: `staleTime: Infinity` — reads the owners once per Safe, no polling, because they rarely change. A failed read is not cached.

### `useComponentStatus`

Reads on-chain status for each emergency component on the current chain.

**How it works**:
1. Filters `EMERGENCY_COMPONENTS` to those available on the current chain
2. Builds a batch of `useReadContracts` calls, one per shutdown call: the component's `statusCheck` if it has one, otherwise the default check for the ABI key of the call, on the contract that the call targets
3. Maps the boolean return values to status strings

Treasury Withdrawals and OHM Minting have a `statusCheck`: they read `active()` on the TRSRY and MINTR modules (`false` = shutdown).

**Default status check per ABI key**:

| ABI Key | Function | `true` = shutdown? |
|---------|----------|-------------------|
| `periphery_enabler` | `isEnabled()` | No (false = shutdown) |
| `cooler_v2` | `borrowsPaused()`, or `liquidationsPaused()` for `setLiquidationsPaused` | Yes (true = shutdown) |
| `cross_chain_bridge` | `bridgeActive()` | No (false = shutdown) |
| `reserve_migrator` | `locallyActive()` | No (false = shutdown) |
| `yield_repurchase_facility` | `isShutdown()` | Yes (true = shutdown) |
| `emergency` | `isActive()` | No (false = shutdown) |

`CCIPTokenPoolConfig.disableAllChains` has no single read. `useCcipRoutesDisabled` lists the routes of the pool with `getSupportedChains()` and reads `isChainDisabled()` for each. The call is in effect only if every route is disabled, or the pool has no routes. If a read fails and no route is known to be open, the call is not confirmed.

The status of a component combines its calls:

| Status | Meaning |
|--------|---------|
| `active` | At least one call is confirmed not in effect, and none is confirmed in effect |
| `partial` | Some calls are in effect, but not all are confirmed |
| `disabled` | Every call is confirmed in effect |
| `unknown` | No call could be checked, because the reads failed or the ABI key has no check. |

If the status is `partial`, `remainingCalls` leaves out the calls that are already in effect, and the dialogs propose only the others. Some contracts revert when they are disabled twice, which would take the whole proposal down.

`completedCalls` holds the calls that are confirmed in effect.

**Returns**: `{ statuses: Record<string, "active" | "partial" | "disabled" | "unknown">, remainingCalls: Record<string, readonly EmergencyCall[]>, completedCalls: Record<string, readonly EmergencyCall[]>, loading: Record<string, boolean> }`

`loading` is per component. Only the CCIP token pool waits for the route reads, so a slow RPC answer there does not hide the other statuses.

**Caching**: `refetchInterval: 30s`, `staleTime: 10s` — on-chain status can change, so we poll.

### `useEmergencyShutdown`

Core mutation hook that builds and proposes a Safe transaction for shutting down a component. It also returns `shutdownBatch`, which does the same for several components (see [Batch Flow](#batch-flow)).

**Flow**:
1. Determines which Safe (Emergency MS or DAO MS) based on `component.owner`
2. For each call in `component.calls`:
   - Looks up the ABI by its key
   - Resolves dynamic args (e.g., token symbols to addresses)
   - Encodes function data via viem's `encodeFunctionData`
3. Initializes Safe Protocol Kit with the connected wallet and account, from wagmi's `getConnectorClient`. This throws if the wallet is on another network
4. Creates a Safe transaction (auto-batches via MultiSend if multiple calls). It takes the next nonce, or the first free nonce if the signer chose the end of the queue (see [Queue position](#queue-position))
5. Signs the transaction with the connected wallet
6. Proposes the transaction to the Safe Transaction Service via API Kit
7. Reads the Safe queues again, so the card shows the new proposal
8. Returns the Safe TX hash and a link to the Safe App

**Dynamic arg resolution**:

Some components have args with `value: "dynamic"` and an `envKey` that describes how to resolve them at runtime:

| `envKey` | Resolution |
|----------|------------|
| `external.tokens.*` | Looks up each comma-separated token in `EMERGENCY_ADDRESSES[chainId].tokens` |

### `usePendingProposals`

Reads the transaction queues of the Emergency MS and the DAO MS on the current chain, and finds the shutdown proposals in them. It takes the `remainingCalls` and `completedCalls` from `useComponentStatus`.

**How it works**, for each Safe:
1. Reads the next nonce on-chain, or from the Safe API if the RPC does not answer within 5 seconds
2. Calls `apiKit.getPendingTransactions(safeAddress)` for the transactions from that nonce on, lowest nonce first
3. Collects the calls of each transaction. A batch is decoded from its MultiSend calldata, but only if it goes to an official Safe MultiSend contract. Other delegatecalls are ignored
4. Matches a transaction to a component if it holds every call that the component still needs, with the same target and the same full calldata. A call that enables the component again does not match
5. Sets `mayFail` if the transaction repeats a call that is already in effect, for any component of that Safe. Some contracts revert when they are disabled twice, and that reverts the whole batch. Others accept it, so the proposal still counts as pending

If several transactions match, the one with the lowest nonce counts, but one without `mayFail` goes first. Only the first page of the Safe API (100 transactions) is read.

**Returns**:
```ts
{
  pendingProposals: Record<string, { nonce, confirmations, threshold, safeAppUrl, mayFail }>;
  queues: Partial<Record<"emergency" | "dao", SafeQueue>>; // "loading", "failed", or "ready" with the conflicts at the next nonce
  refresh: () => void; // reads the queues again
}
```

**Caching**: `refetchInterval: 60s`, `staleTime: 30s`. The queues are also read again when a dialog opens and after a submission. If a read fails, the last known queue stays.

### `useBatchQueue`

Holds the components selected for a batch in React state. The selection is lost on page reload and on a network change.

**Returns**: `batchQueue`, `batchByOwner` (the same components grouped by `"emergency"` / `"dao"`), `addToBatch`, `removeFromBatch` (takes one or more component IDs), `clearBatch` and `isInBatch`.

### `useShutdownCheck`

Runs [`checkShutdowns`](#checkshutdownscomponents-chainid) for a dialog and holds its warnings. Closing the dialog or switching the network cancels a running check, so its result can no longer start a submission.

**Returns**: `{ warnings, isChecking, runCheck, resetCheck }`. `runCheck` resolves to `true` only if the check found nothing and was not cancelled.

---

## Utils

The Safe helpers are in `src/views/EmergencyShutdown/utils/safeTransaction.ts`. In the same folder, `buildTransactions.ts` resolves args and encodes the shutdown calls, and `constants.ts` holds `EXPLORER_URL`, the block explorer base URL per chain.

### `checkShutdowns(components, chainId)`

Simulates every call with `eth_call` from the component's owner Safe before anything is signed. It returns one warning per component with a problem:

- `reverts` — the shutdown would fail if executed now, with the contract, function and reason
- `unchecked` — the check could not run, for example because of an RPC outage or the 10 second timeout

Warnings never block a submission: the dialogs show them and offer "Submit Anyway". The simulation uses the current chain state and tests each call on its own, so a later state change can still make a proposal revert.

### `createSafeApiKit(chainId)`

Creates a `SafeApiKit` instance configured with the chain ID and the `VITE_OLYMPUS_SAFE_API_KEY` env variable. Used by `useIsSafeSigner` (to query Safe info), `usePendingProposals` (to query queued transactions) and `useEmergencyShutdown` (to propose transactions).

### `createSafeProtocolKit(safeAddress, provider)`

Initializes `Safe` Protocol Kit via `Safe.init()`. Currently unused: `useEmergencyShutdown` calls `Safe.init()` directly.

### `getSafeAppUrl(chainId, safeAddress, safeTxHash)`

Builds a URL to the Safe App transaction page so other signers can review and co-sign.

Format: `https://app.safe.global/transactions/tx?safe={prefix}:{safeAddress}&id=multisig_{safeAddress}_{safeTxHash}`

Chain prefix mapping: `eth` (1), `sep` (11155111), `arb1` (42161), `base` (8453), `oeth` (10), `bera` (80094).

---

## Components

### `emergency-component-card.tsx`

Card component for each emergency component. Displays:

- Component name with a block explorer link and an owner badge (Emergency MS / DAO MS)
- Status badge (Active / Partially Disabled / Disabled / Unknown) with loading skeleton
- Severity label with a colored dot (critical / high / medium / low)
- Description text
- "Propose Shutdown" button — enabled only if the user is a signer for the component's owner and the status is not Disabled
- "Add to Batch" / "Remove from Batch" button — shown under the same conditions
- If a pending proposal is found: its confirmation count, as a link to it in the Safe App. If the proposal may fail, the badge is red and a note tells signers to simulate it before they sign. The buttons stay available

A click on the card expands it to show:

- Available networks as badges
- Shutdown actions (function names) as badges
- Shutdown criteria as a bulleted list

### `shutdown-confirm-modal.tsx`

Two-state modal using AlertDialog:

1. **Confirmation state**: Shows component info, target Safe address, transaction details (function signatures), shutdown criteria, and a red "Submit Shutdown Proposal" button. If the pre-signing check finds a problem, it shows a warning and the button changes to "Submit Anyway"
2. **Success state**: Shows the Safe TX hash and a button to open the Safe App where other signers can review and co-sign

### `queue-notice.tsx`

Shown in both dialogs if a queued transaction already uses the next nonce of the Safe. Names the shutdowns among those transactions and offers the [queue position](#queue-position). If the queue cannot be read, it says so and does not block the submission.

### `batch-bar.tsx`

Bar fixed to the bottom of the page while at least one component is selected. Shows the number of selected components, how many proposals they need if both Safes are involved, and the "Clear" and "Review Batch" buttons.

### `batch-review-modal.tsx`

Two-state modal using AlertDialog:

1. **Review state**: Lists the selected components and their calls per Safe, with a red submit button. If the pre-signing check finds a problem, it shows a warning, a button to remove the failing components, and "Submit Anyway"
2. **Outcome state**: Shows one result per Safe — "Submitted" with the Safe TX hash and a Safe App link, or "Failed" with the error. If any Safe failed, a "Review and Retry" button returns to the review state

---

## Access Control

The dashboard implements a strict access gate — components are only visible to authorized signers. The gate is a UI check only: the Safe enforces who can sign and execute.

| State | What the user sees |
|-------|-------------------|
| Not connected | Full-screen "Access Restricted" message with Connect button |
| Connected, loading | Skeleton loader while the Safe owners are read |
| Connected, owners could not be read | Full-screen "Access Check Failed" message with a "Try Again" button |
| Connected, not a signer | Full-screen "Unauthorized" message |
| Connected, signer | Full dashboard with components. If the owners of the other Safe could not be read, a warning with a "Try Again" button |

**Signer permissions** determine which components a user can propose to shut down:

| Emergency MS Signer | DAO MS Signer | Can Propose Shutdown For |
|---------------------|---------------|---------------|
| Yes | No | Only `emergency` owner components |
| No | Yes | Only `dao` owner components |
| Yes | Yes | All components |
| No | No | None (access denied) |

---

## Safe Transaction Flow

```
User clicks "Propose Shutdown"
    │
    ▼
ShutdownConfirmModal opens (confirmation state)
    │
    ▼
User clicks "Submit Shutdown Proposal"
    │
    ▼
checkShutdowns() simulates the calls → on a warning: "Submit Anyway" or cancel
    │
    ├── 1. Resolve dynamic args if needed
    ├── 2. Encode call data (viem encodeFunctionData)
    ├── 3. Safe.init() with the connected wallet (getConnectorClient)
    ├── 4. protocolKit.createTransaction({ transactions, options: { nonce } })
    ├── 5. protocolKit.getTransactionHash()
    ├── 6. protocolKit.signTransaction() → wallet popup
    ├── 7. apiKit.proposeTransaction() → Safe TX Service
    │
    ▼
ShutdownConfirmModal (success state)
    │
    ▼
User clicks "Open in Safe App" → other signers co-sign → execute
```

The Safe Transaction Service API key (`VITE_OLYMPUS_SAFE_API_KEY`) is passed to `SafeApiKit` in the constructor. The API key is required: without it, the constructor throws.

A submitted proposal does not shut anything down. The component stays as it is until the proposal has the required signatures and is executed.

### Queue position

A Safe executes its transactions in nonce order, and each nonce only once. If a queued transaction already has the next nonce, the dialog warns the signer and offers two positions:

| Option | Nonce | Effect |
|--------|-------|--------|
| Execute first (default) | The next nonce | Does not wait for the queue. Once the proposal executes, the queued transactions with the same nonce can no longer execute |
| Add to end of queue | The first nonce after the queue | Cancels nothing, but the proposal waits until all the transactions before it have executed |

Two shutdowns that are proposed one after the other to the same Safe also take the same nonce by default, so only one of them can execute. To shut down several components, use a [batch](#batch-flow), or add the second proposal to the end of the queue.

In a batch, each Safe has its own choice.

If a conflict first shows up while the pre-signing check runs, the dialog does not submit. It shows the options, and the signer submits again.

A proposal that is still being submitted is not in the queue yet. The dialogs warn about it, because another proposal to the same Safe can take the same nonce, also at the end of the queue.

---

## Batch Flow

Signers can select several components and propose them together. Each Safe gets one proposal with the calls of all its selected components.

```
User clicks "Add to Batch" on one or more cards
    │
    ▼
BatchBar → "Review Batch" → BatchReviewModal (review state)
    │
    ▼
User clicks "Submit Batch Proposal" / "Submit 2 Proposals"
    │
    ▼
checkShutdowns() simulates the calls → on a warning: remove, "Submit Anyway" or cancel
    │
    ├── Emergency MS: build calls → sign → propose
    ├── DAO MS:       build calls → sign → propose
    │
    ▼
BatchReviewModal (outcome state): one result per Safe
    │
    ├── Submitted → components leave the selection
    └── Failed    → components stay selected → "Review and Retry"
```

Both Safes are processed in parallel, and a failure on one does not stop the other. `shutdownBatch` returns one `BatchOutcome` per Safe: `owner`, `components`, and either `status: "submitted"` with the `result`, or `status: "failed"` with the `error` message. A retry sends only the components that are still selected.

The calls in one proposal run through MultiSend, so they all succeed or all revert when the proposal is executed.

---

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `VITE_WALLETCONNECT_PROJECT_ID` | Yes | WalletConnect Cloud project ID for RainbowKit |
| `VITE_OLYMPUS_SAFE_API_KEY` | Yes | Safe Transaction Service API key |

Copy `.env.example` to `.env` and fill in the values:

```bash
cp .env.example .env
```

Get your Safe API key from: https://safe.global/ -> Developer Portal -> API Keys

---

## File Structure

```
scripts/
├── emergency-codegen.ts            # Codegen script
└── reenable-sepolia-batch.json     # Safe Transaction Builder batch to re-enable components on Sepolia

src/
├── config/
│   └── wagmi.ts                    # Wagmi + RainbowKit config
├── generated/emergency/            # Auto-generated (do not edit)
│   ├── types.ts
│   ├── components.ts
│   ├── addresses.ts
│   ├── abis/*.json
│   └── index.ts
└── views/EmergencyShutdown/
    ├── index.tsx                    # Main page with access gating
    ├── batch-submission.test.tsx    # Batch flow tests
    ├── components/
    │   ├── emergency-component-card.tsx
    │   ├── shutdown-confirm-modal.tsx
    │   ├── batch-bar.tsx
    │   ├── batch-review-modal.tsx
    │   ├── queue-notice.tsx
    │   ├── shutdown-warnings.tsx
    │   └── index.ts
    ├── hooks/
    │   ├── useIsSafeSigner.ts
    │   ├── useComponentStatus.ts
    │   ├── useCcipRoutesDisabled.ts
    │   ├── useEmergencyShutdown.ts
    │   ├── usePendingProposals.ts
    │   ├── useBatchQueue.ts
    │   ├── useLatest.ts
    │   ├── useShutdownCheck.ts
    │   └── index.ts
    └── utils/
        ├── safeTransaction.ts
        ├── buildTransactions.ts
        ├── buildTransactions.test.ts   # Builds the calls of every component
        ├── checkShutdowns.ts
        ├── queuedCalls.ts
        ├── constants.ts
        └── index.ts
```

---

## Known Limitations

- **Hand-written CCIP ABI**: the upstream emergency ABIs do not have `getSupportedChains()` and `isChainDisabled()`, so `useCcipRoutesDisabled.ts` declares them. If the contracts change, codegen does not update them.
- **Node.js polyfills**: `@safe-global/protocol-kit` uses Node.js built-ins (`Buffer`, `stream`, etc.). The `vite-plugin-node-polyfills` plugin is required in `vite.config.ts` to shim these for the browser.
- **RainbowKit + wagmi version lock**: RainbowKit 2.2.x requires `wagmi ^2.9.0`. Do not upgrade to wagmi v3 without a matching RainbowKit release.
