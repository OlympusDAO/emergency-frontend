import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createPublicClient, custom, encodeErrorResult, encodeFunctionData, parseAbi } from "viem";

import { EMERGENCY_ADDRESSES, EMERGENCY_COMPONENTS } from "@/generated/emergency";
import EmergencyShutdown from "./index.tsx";
import { checkShutdowns } from "./utils";

const mocks = vi.hoisted(() => ({
  user: "0x1111111111111111111111111111111111111111",
  proposeTransaction: vi.fn(),
  /** Answers an `eth_call` simulation. Throws to simulate a revert or an outage. */
  ethCall: vi.fn(),
  /** Result of a status read by contract address. `undefined` means the read failed. */
  readStatus: vi.fn(),
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@rainbow-me/rainbowkit", () => ({ ConnectButton: () => null }));
vi.mock("@/config/wagmi", () => ({ config: {} }));
vi.mock("wagmi/actions", () => ({
  readContract: vi.fn(),
  // A real viem client, so that errors have the same shape as in production.
  call: (_config: unknown, params: { account: `0x${string}`; to: `0x${string}` }) =>
    createPublicClient({
      transport: custom({ request: async () => mocks.ethCall(params) }, { retryCount: 0 }),
    }).call(params),
}));
vi.mock("wagmi", () => ({
  useChainId: () => 1,
  useAccount: () => ({ address: mocks.user, isConnected: true }),
  useReadContracts: ({ contracts }: { contracts: { address: string }[] }) => ({
    data: contracts.map(({ address }) => {
      const result = mocks.readStatus(address);
      return result === undefined ? { status: "failure" } : { status: "success", result };
    }),
    isLoading: false,
  }),
}));
vi.mock("@safe-global/protocol-kit", () => ({
  default: {
    init: async ({ safeAddress }: { safeAddress: string }) => ({
      createTransaction: async (tx: unknown) => tx,
      getTransactionHash: async () => `hash-${safeAddress}`,
      signTransaction: async (tx: unknown) => ({
        data: tx,
        getSignature: () => ({ data: "0xsignature" }),
      }),
    }),
  },
}));
vi.mock("@safe-global/api-kit", () => ({
  default: class {
    getSafeInfo = async () => ({ threshold: 2, owners: [mocks.user] });
    getPendingTransactions = async () => ({ results: [] });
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
  vi.stubGlobal("ethereum", {});
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

function renderPage() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EmergencyShutdown />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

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
