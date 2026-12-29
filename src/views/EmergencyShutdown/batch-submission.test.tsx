import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  ContractFunctionZeroDataError,
  createPublicClient,
  custom,
  encodeErrorResult,
  encodeFunctionData,
  parseAbi,
} from "viem";

import { encodeMultiSendData } from "@safe-global/protocol-kit";
import { EMERGENCY_ADDRESSES, EMERGENCY_COMPONENTS } from "@/generated/emergency";
import EmergencyShutdown from "./index.tsx";
import { checkShutdowns } from "./utils";
import { buildTransactions } from "./utils/buildTransactions.ts";

const mocks = vi.hoisted(() => ({
  user: "0x1111111111111111111111111111111111111111",
  chainId: 1,
  /** Reads the owners of a Safe on-chain. */
  getOwners: vi.fn(),
  /** Reads the owners of a Safe from the Safe API. */
  getSafeInfo: vi.fn(),
  safeInit: vi.fn(),
  wallet: { request: vi.fn() },
  proposeTransaction: vi.fn(),
  /** Reads the nonce of a Safe on-chain. */
  getNonce: vi.fn(),
  /** Reads the queued transactions of a Safe from the Safe API. */
  getPendingTransactions: vi.fn(),
  getNextNonce: vi.fn(),
  /** Answers an `eth_call` simulation. Throws to simulate a revert or an outage. */
  ethCall: vi.fn(),
  /** Result of a status read by contract address. `undefined` means the read failed. */
  readStatus: vi.fn(),
  /** Route selectors of the CCIP token pool. `undefined` means the read failed. */
  getRoutes: vi.fn(),
  /** Tells if a CCIP route is disabled. `undefined` means the read failed. */
  isRouteDisabled: vi.fn(),
  /** `true` while the CCIP route reads have no answer yet. */
  areRoutesLoading: false,
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@rainbow-me/rainbowkit", () => ({ ConnectButton: () => null }));
vi.mock("@/config/wagmi", () => ({ config: {} }));
vi.mock("wagmi/actions", () => ({
  readContract: async (
    _config: unknown,
    { functionName, address }: { functionName: string; address: string },
  ) => (functionName === "getOwners" ? mocks.getOwners(address) : mocks.getNonce(address)),
  getConnectorClient: async () => mocks.wallet,
  // A real viem client, so that errors have the same shape as in production.
  call: (_config: unknown, params: { account: `0x${string}`; to: `0x${string}` }) =>
    createPublicClient({
      transport: custom({ request: async () => mocks.ethCall(params) }, { retryCount: 0 }),
    }).call(params),
}));
vi.mock("wagmi", () => ({
  useChainId: () => mocks.chainId,
  useAccount: () => ({ address: mocks.user, isConnected: true }),
  useReadContracts: ({
    contracts,
  }: {
    contracts: { address: string; functionName: string; args?: unknown[] }[];
  }) => {
    if (mocks.areRoutesLoading && contracts[0]?.functionName === "getSupportedChains") {
      return { data: undefined, isLoading: true };
    }
    const data = contracts.map(({ address, functionName, args }) => {
      let result: unknown;
      if (functionName === "getSupportedChains") result = mocks.getRoutes();
      else if (functionName === "isChainDisabled") result = mocks.isRouteDisabled(args?.[0]);
      else result = mocks.readStatus(address);
      return result === undefined ? { status: "failure" } : { status: "success", result };
    });
    return { data, isLoading: false };
  },
}));
vi.mock("@safe-global/protocol-kit", async (importActual) => ({
  ...(await importActual<typeof import("@safe-global/protocol-kit")>()),
  default: {
    init: async (params: { safeAddress: string }) => {
      mocks.safeInit(params);
      return {
        getNonce: () => mocks.getNonce(params.safeAddress).then(Number),
        createTransaction: async (tx: unknown) => tx,
        getTransactionHash: async () => `hash-${params.safeAddress}`,
        signTransaction: async (tx: unknown) => ({
          data: tx,
          getSignature: () => ({ data: "0xsignature" }),
        }),
      };
    },
  },
}));
vi.mock("@safe-global/api-kit", () => ({
  default: class {
    getSafeInfo = mocks.getSafeInfo;
    getPendingTransactions = mocks.getPendingTransactions;
    getNextNonce = mocks.getNextNonce;
    proposeTransaction = mocks.proposeTransaction;
  },
}));

const { emergency: EMERGENCY_SAFE, dao: DAO_SAFE } = EMERGENCY_ADDRESSES[1].multisigs;
const componentName = (id: string) => EMERGENCY_COMPONENTS.find((c) => c.id === id)!.name;
const EMERGENCY_COMPONENT = componentName("treasury");
const DAO_COMPONENT = componentName("cooler-v2-periphery");

const failingSafes = new Set<string | undefined>();
const proposedSafes = () => mocks.proposeTransaction.mock.calls.map(([p]) => p.safeAddress);

beforeEach(() => {
  vi.clearAllMocks();
  failingSafes.clear();
  mocks.proposeTransaction.mockImplementation(async ({ safeAddress }: { safeAddress: string }) => {
    if (failingSafes.has(safeAddress)) throw new Error("Safe API unavailable");
  });
  mocks.ethCall.mockReset().mockResolvedValue("0x");
  mocks.readStatus.mockReset();
  mocks.getRoutes.mockReset();
  mocks.isRouteDisabled.mockReset();
  mocks.areRoutesLoading = false;
  mocks.chainId = 1;
  mocks.getOwners.mockReset().mockResolvedValue([mocks.user]);
  mocks.getSafeInfo.mockReset().mockResolvedValue({ owners: [mocks.user], nonce: "5" });
  mocks.getNonce.mockReset().mockResolvedValue(5n);
  mocks.getPendingTransactions.mockReset().mockResolvedValue({ results: [] });
  mocks.getNextNonce.mockReset().mockResolvedValue("5");
});

afterEach(() => {
  onlineManager.setOnline(true);
  vi.useRealTimers();
  cleanup();
});

function renderPage() {
  const client = new QueryClient();
  const page = () => (
    <QueryClientProvider client={client}>
      <EmergencyShutdown />
    </QueryClientProvider>
  );
  const { rerender } = render(page());
  switchNetwork = (chainId) => {
    mocks.chainId = chainId;
    rerender(page());
  };
  return userEvent.setup();
}

let switchNetwork: (chainId: number) => void;

const findCard = async (name: string) =>
  (await screen.findByText(name)).closest<HTMLElement>('[data-slot="card"]')!;

async function addToBatchAndReview(...names: string[]) {
  const user = renderPage();
  for (const name of names) {
    const card = await findCard(name);
    await user.click(within(card).getByRole("button", { name: "Add to Batch" }));
  }
  await user.click(screen.getByRole("button", { name: "Review Batch" }));
  return user;
}

async function submitBothSafes() {
  const user = await addToBatchAndReview(EMERGENCY_COMPONENT, DAO_COMPONENT);
  await user.click(await screen.findByRole("button", { name: "Submit 2 Proposals" }));
  return user;
}

test("mixed result shows each Safe and retries only the failed one", async () => {
  failingSafes.add(DAO_SAFE);
  const user = await submitBothSafes();

  await screen.findByText("Batch Partially Submitted");
  const emergency = screen.getByTestId("batch-outcome-emergency");
  expect(emergency.textContent).toContain("Submitted");
  expect(emergency.textContent).toContain(EMERGENCY_COMPONENT);
  expect(emergency.textContent).toContain(`hash-${EMERGENCY_SAFE}`);
  const dao = screen.getByTestId("batch-outcome-dao");
  expect(dao.textContent).toContain("Failed");
  expect(dao.textContent).toContain(DAO_COMPONENT);
  expect(dao.textContent).toContain("Safe API unavailable");
  expect(mocks.toast.warning).toHaveBeenCalledWith("1 of 2 batch proposals submitted, 1 failed");
  expect(mocks.toast.success).not.toHaveBeenCalled();

  failingSafes.clear();
  mocks.proposeTransaction.mockClear();
  await user.click(screen.getByRole("button", { name: "Review and Retry" }));
  const review = screen.getByRole("alertdialog");
  expect(review.textContent).toContain(DAO_COMPONENT);
  expect(review.textContent).not.toContain(EMERGENCY_COMPONENT);
  await user.click(within(review).getByRole("button", { name: "Submit Batch Proposal" }));

  await screen.findByText("Batch Proposal Submitted");
  expect(proposedSafes()).toEqual([DAO_SAFE]);
  expect(screen.queryByText("Review Batch")).toBeNull();
});

test("total failure shows each error and keeps the whole selection", async () => {
  failingSafes.add(EMERGENCY_SAFE).add(DAO_SAFE);
  const user = await submitBothSafes();

  await screen.findByText("Batch Proposals Failed");
  for (const owner of ["emergency", "dao"]) {
    expect(screen.getByTestId(`batch-outcome-${owner}`).textContent).toContain(
      "Safe API unavailable",
    );
  }
  expect(mocks.toast.error).toHaveBeenCalledWith("2 batch proposals failed");

  await user.click(screen.getByRole("button", { name: "Review and Retry" }));
  expect(screen.getByRole("button", { name: "Submit 2 Proposals" })).toBeTruthy();
});

test("total success clears the selection and offers no retry", async () => {
  await submitBothSafes();

  await screen.findByText("Batch Proposals Submitted");
  expect(proposedSafes().sort()).toEqual([EMERGENCY_SAFE, DAO_SAFE].sort());
  expect(mocks.toast.success).toHaveBeenCalledWith("2 batch proposals submitted");
  expect(screen.queryByRole("button", { name: "Review and Retry" })).toBeNull();
  expect(screen.queryByText("Review Batch")).toBeNull();
});

test("Yield Repurchase Facility shutdown sends USDS and sUSDS to the treasury", async () => {
  const user = await addToBatchAndReview(componentName("yield-repurchase-facility"));
  await user.click(await screen.findByRole("button", { name: "Submit Batch Proposal" }));

  await screen.findByText("Batch Proposal Submitted");
  expect(proposedSafes()).toEqual([DAO_SAFE]);
  const [{ safeTransactionData }] = mocks.proposeTransaction.mock.calls[0];
  expect(safeTransactionData.transactions).toEqual([
    {
      to: EMERGENCY_ADDRESSES[1].contracts.YieldRepurchaseFacility,
      value: "0",
      data: encodeFunctionData({
        abi: parseAbi(["function shutdown(address[] tokensToTransfer)"]),
        args: [
          [
            "0xdC035D45d973E3EC169d2276DDab16f1e407384F", // USDS
            "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD", // sUSDS
          ],
        ],
      }),
    },
  ]);
});

const { contracts } = EMERGENCY_ADDRESSES[1];
const NOT_AUTHORISED = "0x1648fd01";
const NOT_ENABLED = "0x7ea8ac56";

const revertCallsTo = (target: string, data: string) =>
  mocks.ethCall.mockImplementation(async ({ to }: { to: string }) => {
    if (to !== target) return "0x";
    throw Object.assign(new Error("execution reverted"), { code: 3, data });
  });

test("a call that would revert stops the batch before signing and can be removed", async () => {
  revertCallsTo(contracts.ConvertibleDepositAuctioneerLimitOrders, NOT_AUTHORISED);
  const limitOrders = componentName("cd-limit-orders");
  const bridge = componentName("layerzero-bridge");
  const user = await addToBatchAndReview(limitOrders, bridge);
  await user.click(await screen.findByRole("button", { name: "Submit Batch Proposal" }));

  const warning = await screen.findByRole("alert");
  expect(warning.textContent).toContain(limitOrders);
  expect(warning.textContent).toContain(
    "ConvertibleDepositAuctioneerLimitOrders.disable: the DAO MS is not authorized",
  );
  expect(warning.textContent).not.toContain(bridge);
  expect(mocks.ethCall.mock.calls.every(([{ account }]) => account === DAO_SAFE)).toBe(true);
  expect(mocks.proposeTransaction).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "Remove Failing Component" }));
  await user.click(screen.getByRole("button", { name: "Submit Batch Proposal" }));

  await screen.findByText("Batch Proposal Submitted");
  const [{ safeTransactionData }] = mocks.proposeTransaction.mock.calls[0];
  expect(safeTransactionData.transactions.map((t: { to: string }) => t.to)).toEqual([
    contracts.CrossChainBridge,
  ]);
});

test("Submit Anyway proposes a shutdown that would revert", async () => {
  revertCallsTo(contracts.ConvertibleDepositAuctioneerLimitOrders, NOT_AUTHORISED);
  const user = renderPage();
  const card = await findCard(componentName("cd-limit-orders"));
  await user.click(within(card).getByRole("button", { name: "Propose Shutdown" }));
  await user.click(await screen.findByRole("button", { name: "Submit Shutdown Proposal" }));

  expect((await screen.findByRole("alert")).textContent).toContain("would fail if executed now");
  expect(mocks.proposeTransaction).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "Submit Anyway" }));
  await screen.findByText("Proposal Submitted");
  expect(proposedSafes()).toEqual([DAO_SAFE]);
});

test("an RPC outage only warns and does not block the submission", async () => {
  mocks.ethCall.mockRejectedValue(new Error("fetch failed"));
  const user = await submitBothSafes();

  const warning = await screen.findByRole("alert");
  expect(warning.textContent).toContain("The shutdown was not checked");
  expect(warning.textContent).not.toContain("would fail");
  expect(screen.queryByRole("button", { name: /Remove Failing/ })).toBeNull();

  await user.click(screen.getByRole("button", { name: "Submit Anyway" }));
  await screen.findByText("Batch Proposals Submitted");
});

test("a panic is not reported as a missing authorization", async () => {
  const panic = encodeErrorResult({
    abi: parseAbi(["error Panic(uint256)"]),
    errorName: "Panic",
    args: [17n],
  });
  revertCallsTo(contracts.CrossChainBridge, panic);
  const component = EMERGENCY_COMPONENTS.find((c) => c.id === "layerzero-bridge")!;

  const [warning] = await checkShutdowns([component], 1);
  expect(warning).toMatchObject({
    kind: "reverts",
    message: "CrossChainBridge.setBridgeStatus: the call reverts with Panic(17)",
  });
});

test("a call that times out does not hide the revert of another call", async () => {
  vi.useFakeTimers();
  mocks.ethCall.mockImplementation(({ to }: { to: string }) => {
    if (to !== contracts.EmissionManager) return new Promise(() => {});
    throw Object.assign(new Error("execution reverted"), { code: 3, data: NOT_ENABLED });
  });
  const component = EMERGENCY_COMPONENTS.find((c) => c.id === "emission-manager")!;

  const check = checkShutdowns([component], 1);
  await vi.advanceTimersByTimeAsync(10_000);
  const [warning] = await check;
  expect(warning).toMatchObject({
    kind: "reverts",
    message: "EmissionManager.disable: the contract is already disabled",
  });
});

test("closing the dialog during the check does not submit", async () => {
  let finishCheck = (_: string) => {};
  mocks.ethCall.mockReturnValue(new Promise((resolve) => (finishCheck = resolve)));
  const user = await addToBatchAndReview(EMERGENCY_COMPONENT);
  await user.click(await screen.findByRole("button", { name: "Submit Batch Proposal" }));
  await screen.findByRole("button", { name: "Checking..." });
  await user.click(screen.getByRole("button", { name: "Cancel" }));

  finishCheck("0x");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(mocks.proposeTransaction).not.toHaveBeenCalled();
});

test("a partly disabled component proposes only the contracts that are still on", async () => {
  mocks.readStatus.mockImplementation(
    (address) => address !== contracts.ConvertibleDepositAuctioneer,
  );
  revertCallsTo(contracts.ConvertibleDepositAuctioneer, NOT_ENABLED);
  const user = renderPage();
  const card = await findCard(componentName("emission-manager"));
  expect(card.textContent).toContain("Partially Disabled");
  await user.click(within(card).getByRole("button", { name: "Propose Shutdown" }));
  await user.click(await screen.findByRole("button", { name: "Submit Shutdown Proposal" }));

  await screen.findByText("Proposal Submitted");
  const [{ safeTransactionData }] = mocks.proposeTransaction.mock.calls[0];
  expect(safeTransactionData.transactions.map((t: { to: string }) => t.to)).toEqual([
    contracts.EmissionManager,
  ]);
});

test("a component is Disabled only if every contract is confirmed off", async () => {
  mocks.readStatus.mockImplementation((address) =>
    address === contracts.ConvertibleDepositAuctioneer ? undefined : false,
  );
  renderPage();

  const unreadable = await findCard(componentName("emission-manager"));
  expect(unreadable.textContent).toContain("Partially Disabled");
  const off = await findCard(DAO_COMPONENT);
  expect(
    within(off).getByRole<HTMLButtonElement>("button", { name: "Already Disabled" }).disabled,
  ).toBe(true);
});

const CCIP_POOL = componentName("ccip-token-pool-mainnet");
const CCIP_POOL_CALLS = buildTransactions(
  EMERGENCY_COMPONENTS.filter((c) => c.id === "ccip-token-pool-mainnet"),
  1,
);

/** Proposes the CCIP pool shutdown and returns the calls in the proposal. */
async function proposeCcipShutdown() {
  const user = renderPage();
  const card = await findCard(CCIP_POOL);
  expect(card.textContent).toContain("Partially Disabled");
  await user.click(within(card).getByRole("button", { name: "Propose Shutdown" }));
  await user.click(await screen.findByRole("button", { name: "Submit Shutdown Proposal" }));
  await screen.findByText("Proposal Submitted");
  return mocks.proposeTransaction.mock.calls[0][0].safeTransactionData.transactions;
}

test.each([
  ["every route is", [1n, 2n]],
  ["the pool has no routes and the policies are", []],
])("the CCIP pool is Disabled if %s off", async (_, routes) => {
  mocks.readStatus.mockReturnValue(false);
  mocks.getRoutes.mockReturnValue(routes);
  mocks.isRouteDisabled.mockReturnValue(true);
  renderPage();

  const card = await findCard(CCIP_POOL);
  expect(within(card).getByRole("button", { name: "Already Disabled" })).toBeTruthy();
});

test.each([
  ["a route is open", [1n, 2n], false],
  ["a route cannot be read", [1n, 2n], undefined],
  ["the routes cannot be listed", undefined, true],
])("the CCIP pool still offers to disable the routes if %s", async (_, routes, secondRoute) => {
  mocks.readStatus.mockReturnValue(false);
  mocks.getRoutes.mockReturnValue(routes);
  mocks.isRouteDisabled.mockImplementation((route) => (route === 1n ? true : secondRoute));

  expect(await proposeCcipShutdown()).toEqual([CCIP_POOL_CALLS[0]]);
});

test("the CCIP pool proposes only the policies if every route is already off", async () => {
  mocks.readStatus.mockReturnValue(true);
  mocks.getRoutes.mockReturnValue([1n, 2n]);
  mocks.isRouteDisabled.mockReturnValue(true);

  expect(await proposeCcipShutdown()).toEqual(CCIP_POOL_CALLS.slice(1));
});

test("slow CCIP route reads do not hide the status of other components", async () => {
  mocks.readStatus.mockReturnValue(true);
  mocks.areRoutesLoading = true;
  renderPage();

  expect(within(await findCard(EMERGENCY_COMPONENT)).getByText("Active")).toBeTruthy();
  expect(within(await findCard(CCIP_POOL)).queryByText("Active")).toBeNull();
});

/** Makes the next proposal wait until the returned function is called. */
function holdNextProposal() {
  let finish = () => {};
  mocks.proposeTransaction.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  return () => finish();
}

async function openShutdownDialog(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(within(await findCard(name)).getByRole("button", { name: "Propose Shutdown" }));
  return screen.findByRole("alertdialog");
}

test("a network switch clears the selection and closes the review", async () => {
  await addToBatchAndReview(componentName("layerzero-bridge"));
  expect((await screen.findByRole("alertdialog")).textContent).toContain("on mainnet");

  switchNetwork(42161);
  await findCard(componentName("layerzero-bridge"));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByText("Review Batch")).toBeNull();
});

test("a proposal that ends after its dialog closed does not claim another component", async () => {
  const finishProposal = holdNextProposal();
  const user = renderPage();
  await openShutdownDialog(user, EMERGENCY_COMPONENT);
  await user.click(screen.getByRole("button", { name: "Submit Shutdown Proposal" }));
  await screen.findByRole("button", { name: "Submitting..." });
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

  const dialog = await openShutdownDialog(user, DAO_COMPONENT);
  expect(dialog.textContent).toContain("Networkmainnet");
  finishProposal();
  await waitFor(() =>
    expect(mocks.toast.success).toHaveBeenCalledWith(
      `Shutdown proposal submitted for ${EMERGENCY_COMPONENT}`,
    ),
  );
  expect(screen.queryByText("Proposal Submitted")).toBeNull();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Submit Shutdown Proposal" }).disabled,
  ).toBe(false);
});

test("a component stays pending while another component is submitted", async () => {
  const finishFirst = holdNextProposal();
  const finishSecond = holdNextProposal();
  const user = renderPage();
  for (const name of [EMERGENCY_COMPONENT, DAO_COMPONENT]) {
    await openShutdownDialog(user, name);
    await user.click(screen.getByRole("button", { name: "Submit Shutdown Proposal" }));
    await screen.findByRole("button", { name: "Submitting..." });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  }

  await openShutdownDialog(user, EMERGENCY_COMPONENT);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Submitting..." }).disabled).toBe(
    true,
  );

  finishFirst();
  finishSecond();
  await screen.findByText("Proposal Submitted");
});

test("a batch that ends after its dialog closed does not replace the next review", async () => {
  const finishProposal = holdNextProposal();
  const user = await addToBatchAndReview(EMERGENCY_COMPONENT);
  await user.click(await screen.findByRole("button", { name: "Submit Batch Proposal" }));
  await screen.findByRole("button", { name: "Submitting..." });
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  finishProposal();
  await waitFor(() => expect(mocks.toast.success).toHaveBeenCalled());

  const card = await findCard(DAO_COMPONENT);
  await user.click(within(card).getByRole("button", { name: "Add to Batch" }));
  await user.click(screen.getByRole("button", { name: "Review Batch" }));
  const review = await screen.findByRole("alertdialog");
  expect(review.textContent).toContain("Review Batch Shutdown");
  expect(review.textContent).toContain(DAO_COMPONENT);
});

test("signs with the connected wallet and account", async () => {
  await submitBothSafes();
  await screen.findByText("Batch Proposals Submitted");
  expect(mocks.safeInit).toHaveBeenCalledTimes(2);
  for (const [params] of mocks.safeInit.mock.calls) {
    expect(params).toMatchObject({ provider: mocks.wallet, signer: mocks.user });
  }
});

test.each([
  ["Safe API", mocks.getSafeInfo],
  ["network", mocks.getOwners],
])("an outage of the %s alone does not lock signers out", async (_, source) => {
  source.mockRejectedValue(new Error("unavailable"));
  renderPage();
  await findCard(EMERGENCY_COMPONENT);
  expect(screen.queryByText("Signer Check Incomplete")).toBeNull();
});

test("a failed signer check is not shown as unauthorized and can be retried", async () => {
  mocks.getOwners.mockRejectedValue(new Error("unavailable"));
  mocks.getSafeInfo.mockRejectedValue(new Error("unavailable"));
  const user = renderPage();
  await screen.findByText("Access Check Failed");
  expect(screen.queryByText("Unauthorized")).toBeNull();

  mocks.getOwners.mockResolvedValue([mocks.user]);
  await user.click(screen.getByRole("button", { name: "Try Again" }));
  await findCard(EMERGENCY_COMPONENT);
});

test("an offline signer check is not shown as unauthorized", async () => {
  onlineManager.setOnline(false);
  mocks.getOwners.mockRejectedValue(new Error("offline"));
  mocks.getSafeInfo.mockRejectedValue(new Error("offline"));
  renderPage();
  await screen.findByText("Access Check Failed");
});

test("an empty RPC answer does not override the owners from the Safe API", async () => {
  mocks.getOwners.mockRejectedValue(
    new ContractFunctionZeroDataError({ functionName: "getOwners" }),
  );
  mocks.getSafeInfo.mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { owners: [mocks.user] };
  });
  renderPage();
  await findCard(EMERGENCY_COMPONENT);
});

test("a signer check that hangs ends in a retry instead of loading forever", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  mocks.getOwners.mockReturnValue(new Promise(() => {}));
  mocks.getSafeInfo.mockRejectedValue(new Error("unavailable"));
  renderPage();
  await vi.advanceTimersByTimeAsync(10_000);
  await screen.findByText("Access Check Failed");
});

test("a failed check of one Safe keeps the other Safe usable", async () => {
  const onlyEmergency = async (safe: string) => {
    if (safe === DAO_SAFE) throw new Error("unavailable");
    return [mocks.user];
  };
  mocks.getOwners.mockImplementation(onlyEmergency);
  mocks.getSafeInfo.mockImplementation(async (safe) => ({ owners: await onlyEmergency(safe) }));
  renderPage();

  const canPropose = async (name: string) =>
    !within(await findCard(name)).getByRole<HTMLButtonElement>("button", {
      name: "Propose Shutdown",
    }).disabled;
  expect(await canPropose(EMERGENCY_COMPONENT)).toBe(true);
  expect(await canPropose(DAO_COMPONENT)).toBe(false);
  expect(screen.getByText(/could not read the signers of the DAO MS/)).toBeTruthy();
});

test("a wallet that is on neither Safe is unauthorized", async () => {
  // The Safe address can have no contract on a chain, which means no signers.
  mocks.getOwners.mockRejectedValue(
    new ContractFunctionZeroDataError({ functionName: "getOwners" }),
  );
  mocks.getSafeInfo.mockRejectedValue(new Error("Not Found"));
  renderPage();
  await screen.findByText("Unauthorized");
});

test("components with several calls to the same function have unique keys", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  const user = await addToBatchAndReview(DAO_COMPONENT);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await openShutdownDialog(user, DAO_COMPONENT);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await user.click(await findCard(DAO_COMPONENT));

  const messages = consoleError.mock.calls.map(([message]) => String(message));
  consoleError.mockRestore();
  expect(messages.filter((m) => m.includes("same key"))).toEqual([]);
});

type QueuedCall = { to: string; data: string; operation?: number };

/** A queued transaction as the Safe API returns it. Several calls make a batch. */
function queuedTx(nonce: number, calls: QueuedCall[]) {
  const [first] = calls;
  const single = { to: first.to, data: first.data, operation: first.operation ?? 0 };
  const batch = {
    to: "0x9641d764fc13c8B624c04430C7356C1C7C8102e2",
    data: encodeFunctionData({
      abi: parseAbi(["function multiSend(bytes transactions)"]),
      args: [
        encodeMultiSendData(
          calls.map((c) => ({ ...c, value: "0", operation: c.operation ?? 0 })),
        ) as `0x${string}`,
      ],
    }),
    operation: 1,
  };
  return {
    ...(calls.length === 1 ? single : batch),
    nonce: String(nonce),
    safeTxHash: `0xqueued${nonce}`,
    confirmations: [{}],
    confirmationsRequired: 3,
  };
}

const queueIn = (safe: string | undefined, ...results: ReturnType<typeof queuedTx>[]) =>
  mocks.getPendingTransactions.mockImplementation(async (address: string) => ({
    results: address === safe ? results : [],
  }));

const shutdownCalls = (...ids: string[]) =>
  buildTransactions(
    EMERGENCY_COMPONENTS.filter((c) => ids.includes(c.id)),
    1,
  );

const UNRELATED_CALL = { to: "0x2222222222222222222222222222222222222222", data: "0x12345678" };

const findPendingLink = async (name: string) =>
  within(await findCard(name)).findByRole<HTMLAnchorElement>("link", { name: /Pending 1\/3/ });

const queryPendingLink = async (name: string) =>
  within(await findCard(name)).queryByRole("link", { name: /Pending/ });

test("a batch in the queue marks each of its components and hides no button", async () => {
  queueIn(DAO_SAFE, queuedTx(5, shutdownCalls("cooler-v2-periphery", "layerzero-bridge")));
  const user = renderPage();

  const link = await findPendingLink(DAO_COMPONENT);
  expect(link.href).toContain("0xqueued5");
  await findPendingLink(componentName("layerzero-bridge"));
  expect(await queryPendingLink(componentName("cd-limit-orders"))).toBeNull();

  const card = await findCard(DAO_COMPONENT);
  await user.click(within(card).getByRole("button", { name: "Add to Batch" }));
  within(card).getByRole("button", { name: "Remove from Batch" });
  expect(
    within(card).getByRole<HTMLButtonElement>("button", { name: "Propose Shutdown" }).disabled,
  ).toBe(false);
});

test("a queued call that does not shut the component down is not a pending shutdown", async () => {
  const bridge = contracts.CrossChainBridge;
  const setBridgeStatus = (active: boolean) =>
    encodeFunctionData({ abi: parseAbi(["function setBridgeStatus(bool)"]), args: [active] });
  const [heart] = shutdownCalls("cd-limit-orders");
  queueIn(
    DAO_SAFE,
    queuedTx(5, [{ to: bridge, data: setBridgeStatus(true) }]),
    queuedTx(6, [{ to: bridge, data: setBridgeStatus(false), operation: 1 }]),
    queuedTx(7, [UNRELATED_CALL, { to: bridge, data: setBridgeStatus(false), operation: 1 }]),
    queuedTx(8, [heart]),
  );
  renderPage();

  await findPendingLink(componentName("cd-limit-orders"));
  expect(await queryPendingLink(componentName("layerzero-bridge"))).toBeNull();
});

test("a batch through an unknown contract is not a pending shutdown", async () => {
  const batch = queuedTx(5, shutdownCalls("cooler-v2-periphery"));
  queueIn(
    DAO_SAFE,
    // A delegatecall can do anything, whatever its calldata looks like.
    { ...batch, to: UNRELATED_CALL.to },
    queuedTx(6, shutdownCalls("layerzero-bridge")),
  );
  renderPage();

  await findPendingLink(componentName("layerzero-bridge"));
  expect(await queryPendingLink(DAO_COMPONENT)).toBeNull();
});

test("a proposal is pending only if it holds every call that is still needed", async () => {
  const calls = shutdownCalls("emission-manager");
  const { owner } = EMERGENCY_COMPONENTS.find((c) => c.id === "emission-manager")!;
  const stillNeeded = calls.filter((c) => c.to === contracts.EmissionManager);
  expect(stillNeeded.length).toBeLessThan(calls.length);
  queueIn(EMERGENCY_ADDRESSES[1].multisigs[owner], queuedTx(5, stillNeeded));

  renderPage();
  const name = componentName("emission-manager");
  await waitFor(() => expect(mocks.getPendingTransactions).toHaveBeenCalledTimes(2));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(await queryPendingLink(name)).toBeNull();
  cleanup();

  mocks.readStatus.mockImplementation(
    (address) => address !== contracts.ConvertibleDepositAuctioneer,
  );
  renderPage();
  await findPendingLink(name);
});

/** The Auctioneer is already off, and the Emission Manager is still on. */
const disableAuctioneerOnly = () =>
  mocks.readStatus.mockImplementation(
    (address) => address !== contracts.ConvertibleDepositAuctioneer,
  );
const emissionManager = EMERGENCY_COMPONENTS.find((c) => c.id === "emission-manager")!;
const emissionManagerSafe = EMERGENCY_ADDRESSES[1].multisigs[emissionManager.owner];

test("a pending proposal that repeats a call already in effect may fail", async () => {
  // Another component in the same batch fails with it.
  const other = EMERGENCY_COMPONENTS.find(
    (c) =>
      c.owner === emissionManager.owner &&
      c.id !== emissionManager.id &&
      c.availableOn.includes("mainnet"),
  )!;
  queueIn(emissionManagerSafe, queuedTx(5, shutdownCalls(emissionManager.id, other.id)));

  mocks.readStatus.mockReturnValue(undefined);
  renderPage();
  expect((await findPendingLink(emissionManager.name)).textContent).not.toContain("may fail");
  expect(screen.queryByText(/already in effect/)).toBeNull();
  cleanup();

  disableAuctioneerOnly();
  renderPage();
  for (const { name } of [emissionManager, other]) {
    expect((await findPendingLink(name)).textContent).toContain("may fail");
    within(await findCard(name)).getByText(/already in effect/);
  }
});

test("a pending proposal without repeated calls is shown before one that may fail", async () => {
  disableAuctioneerOnly();
  const calls = shutdownCalls(emissionManager.id);
  queueIn(
    emissionManagerSafe,
    queuedTx(5, calls),
    queuedTx(
      6,
      calls.filter((c) => c.to === contracts.EmissionManager),
    ),
  );
  const user = renderPage();

  const link = await findPendingLink(emissionManager.name);
  expect(link.href).toContain("0xqueued6");
  expect(link.textContent).not.toContain("may fail");

  // The first one still competes for the next nonce.
  const dialog = await openShutdownDialog(user, emissionManager.name);
  expect(dialog.textContent).toContain(`includes the shutdown of ${emissionManager.name}`);
});

const proposedNonces = () =>
  Object.fromEntries(
    mocks.proposeTransaction.mock.calls.map(([p]) => [
      p.safeAddress,
      p.safeTransactionData.options.nonce,
    ]),
  );

test("a conflict is shown, and the proposal still takes the next nonce by default", async () => {
  queueIn(DAO_SAFE, queuedTx(5, shutdownCalls("layerzero-bridge")), queuedTx(6, [UNRELATED_CALL]));
  const user = renderPage();
  await openShutdownDialog(user, DAO_COMPONENT);

  const notice = await screen.findByRole("group", { name: "DAO MS queue position" });
  expect(notice.textContent).toContain("A transaction is already queued next in the DAO MS");
  expect(notice.textContent).toContain(
    `includes the shutdown of ${componentName("layerzero-bridge")}`,
  );
  expect(within(notice).getByRole<HTMLInputElement>("radio", { name: /first/ }).checked).toBe(true);

  await user.click(screen.getByRole("button", { name: "Submit Shutdown Proposal" }));
  await screen.findByText("Proposal Submitted");
  expect(proposedNonces()).toEqual({ [DAO_SAFE!]: undefined });
  expect(mocks.getNextNonce).not.toHaveBeenCalled();
});

test("a proposal can go to the end of the queue", async () => {
  queueIn(DAO_SAFE, queuedTx(5, [UNRELATED_CALL]), queuedTx(6, [UNRELATED_CALL]));
  mocks.getNextNonce.mockResolvedValue("7");
  const user = renderPage();
  await openShutdownDialog(user, DAO_COMPONENT);
  await user.click(await screen.findByRole("radio", { name: /end of queue/ }));
  await user.click(screen.getByRole("button", { name: "Submit Shutdown Proposal" }));
  await screen.findByText("Proposal Submitted");
  expect(proposedNonces()).toEqual({ [DAO_SAFE!]: 7 });
});

test("the queue choice of a batch applies to one Safe only and is not remembered", async () => {
  queueIn(DAO_SAFE, queuedTx(5, [UNRELATED_CALL]));
  mocks.getNextNonce.mockResolvedValue("6");
  const user = await addToBatchAndReview(EMERGENCY_COMPONENT, DAO_COMPONENT);
  await user.click(await screen.findByRole("radio", { name: /end of queue/ }));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

  await user.click(screen.getByRole("button", { name: "Review Batch" }));
  const end = await screen.findByRole<HTMLInputElement>("radio", { name: /end of queue/ });
  expect(end.checked).toBe(false);
  await user.click(end);
  await user.click(screen.getByRole("button", { name: "Submit 2 Proposals" }));
  await screen.findByText("Batch Proposals Submitted");
  expect(proposedNonces()).toEqual({ [EMERGENCY_SAFE!]: undefined, [DAO_SAFE!]: 6 });
});

test("the end of the queue is never a nonce that the Safe already used", async () => {
  queueIn(DAO_SAFE, queuedTx(5, [UNRELATED_CALL]));
  const user = renderPage();
  await openShutdownDialog(user, DAO_COMPONENT);
  await user.click(await screen.findByRole("radio", { name: /end of queue/ }));
  // The queued transaction executes, and the Safe API has not seen it yet.
  mocks.getNonce.mockResolvedValue(6n);
  mocks.getNextNonce.mockResolvedValue("5");
  await user.click(screen.getByRole("button", { name: "Submit Shutdown Proposal" }));
  await screen.findByText("Proposal Submitted");
  expect(proposedNonces()).toEqual({ [DAO_SAFE!]: 6 });
});

test.each([
  ["dialog", "Submit Shutdown Proposal"],
  ["batch review", "Submit Batch Proposal"],
])("the queue choice in the %s is locked while the shutdown is checked", async (view, submit) => {
  queueIn(DAO_SAFE, queuedTx(5, [UNRELATED_CALL]));
  mocks.ethCall.mockReturnValue(new Promise(() => {}));
  const user =
    view === "dialog" ? renderPage() : await addToBatchAndReview(componentName("layerzero-bridge"));
  if (view === "dialog") await openShutdownDialog(user, componentName("layerzero-bridge"));
  const end = await screen.findByRole("radio", { name: /end of queue/ });
  await user.click(screen.getByRole("button", { name: submit }));
  await screen.findByRole("button", { name: "Checking..." });
  expect(end.matches(":disabled")).toBe(true);
});

test.each([
  ["dialog", "Submit Shutdown Proposal", "Proposal Submitted"],
  ["batch review", "Submit Batch Proposal", "Batch Proposal Submitted"],
])("a conflict that appears during the check in the %s stops the submission", async (view, submit, done) => {
  const user = renderPage();
  await waitFor(() => expect(mocks.getPendingTransactions).toHaveBeenCalledTimes(2));
  let finishRead = (_: unknown) => {};
  mocks.getPendingTransactions.mockReturnValue(new Promise((resolve) => (finishRead = resolve)));
  let finishCheck = (_: string) => {};
  mocks.ethCall.mockReturnValue(new Promise((resolve) => (finishCheck = resolve)));

  if (view === "dialog") {
    await openShutdownDialog(user, DAO_COMPONENT);
  } else {
    const card = await findCard(DAO_COMPONENT);
    await user.click(within(card).getByRole("button", { name: "Add to Batch" }));
    await user.click(screen.getByRole("button", { name: "Review Batch" }));
  }
  await user.click(await screen.findByRole("button", { name: submit }));
  await screen.findByRole("button", { name: "Checking..." });
  finishRead({ results: [queuedTx(5, [UNRELATED_CALL])] });
  await screen.findByRole("group", { name: "DAO MS queue position" });
  finishCheck("0x");

  const button = await screen.findByRole("button", { name: submit });
  expect(mocks.proposeTransaction).not.toHaveBeenCalled();
  await user.click(button);
  await screen.findByText(done);
});

test("a dialog warns while another proposal to the same Safe is submitted", async () => {
  const finishProposal = holdNextProposal();
  const user = renderPage();
  await openShutdownDialog(user, EMERGENCY_COMPONENT);
  await user.click(screen.getByRole("button", { name: "Submit Shutdown Proposal" }));
  await screen.findByRole("button", { name: "Submitting..." });
  const warning = /Another proposal to the Emergency MS is still being submitted/;
  expect(screen.queryByText(warning)).toBeNull();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

  await openShutdownDialog(user, DAO_COMPONENT);
  expect(screen.queryByText(/still being submitted/)).toBeNull();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

  await openShutdownDialog(user, componentName("minter"));
  await screen.findByText(warning);
  finishProposal();
  await waitFor(() => expect(screen.queryByText(warning)).toBeNull());
});

test("transactions that are queued later do not conflict", async () => {
  queueIn(DAO_SAFE, queuedTx(6, shutdownCalls("layerzero-bridge")));
  const user = renderPage();
  await findPendingLink(componentName("layerzero-bridge"));
  await openShutdownDialog(user, DAO_COMPONENT);
  expect(screen.queryByRole("group", { name: /queue position/ })).toBeNull();
});

test("a queue that cannot be read does not block the submission", async () => {
  mocks.getPendingTransactions.mockRejectedValue(new Error("unavailable"));
  const user = renderPage();
  await openShutdownDialog(user, DAO_COMPONENT);
  await screen.findByText(/DAO MS queue could not be read/, {}, { timeout: 3_000 });
  await user.click(screen.getByRole("button", { name: "Submit Shutdown Proposal" }));
  await screen.findByText("Proposal Submitted");
});

test("a new proposal shows as pending right after the submission", async () => {
  const user = renderPage();
  await openShutdownDialog(user, DAO_COMPONENT);
  mocks.proposeTransaction.mockImplementation(async () => {
    queueIn(DAO_SAFE, queuedTx(5, shutdownCalls("cooler-v2-periphery")));
  });
  await user.click(screen.getByRole("button", { name: "Submit Shutdown Proposal" }));
  await screen.findByText("Proposal Submitted");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await findPendingLink(DAO_COMPONENT);
});

test("a stalled RPC does not hide the queue", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  mocks.getNonce.mockReturnValue(new Promise(() => {}));
  queueIn(DAO_SAFE, queuedTx(5, shutdownCalls("layerzero-bridge")));
  renderPage();
  await findCard(DAO_COMPONENT);
  await vi.advanceTimersByTimeAsync(5_000);
  await findPendingLink(componentName("layerzero-bridge"));
});

test("the CCIP pool withdrawal is not offered", () => {
  const functions = EMERGENCY_COMPONENTS.flatMap((c) => c.calls.map((call) => call.function));
  expect(functions).not.toContain("withdrawLiquidity");
});
