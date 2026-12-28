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

import { EMERGENCY_ADDRESSES, EMERGENCY_COMPONENTS } from "@/generated/emergency";
import EmergencyShutdown from "./index.tsx";
import { checkShutdowns } from "./utils";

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
  readContract: async (
    _config: unknown,
    { functionName, address }: { functionName: string; address: string },
  ) => (functionName === "getOwners" ? mocks.getOwners(address) : undefined),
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
    init: async (params: { safeAddress: string }) => {
      mocks.safeInit(params);
      return {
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
  mocks.chainId = 1;
  mocks.getOwners.mockReset().mockResolvedValue([mocks.user]);
  mocks.getSafeInfo.mockReset().mockResolvedValue({ owners: [mocks.user] });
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
