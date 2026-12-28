import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { encodeFunctionData, parseAbi } from "viem";

import { EMERGENCY_ADDRESSES, EMERGENCY_COMPONENTS } from "@/generated/emergency";
import EmergencyShutdown from "./index.tsx";

const mocks = vi.hoisted(() => ({
  user: "0x1111111111111111111111111111111111111111",
  proposeTransaction: vi.fn(),
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@rainbow-me/rainbowkit", () => ({ ConnectButton: () => null }));
vi.mock("@/config/wagmi", () => ({ config: {} }));
vi.mock("wagmi/actions", () => ({ readContract: vi.fn() }));
vi.mock("wagmi", () => ({
  useChainId: () => 1,
  useAccount: () => ({ address: mocks.user, isConnected: true }),
  useReadContracts: () => ({ data: undefined, isLoading: false }),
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
  vi.stubGlobal("ethereum", {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function addToBatchAndReview(...names: string[]) {
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EmergencyShutdown />
    </QueryClientProvider>,
  );
  for (const name of names) {
    const card = (await screen.findByText(name)).closest<HTMLElement>('[data-slot="card"]')!;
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

  await screen.findByText("Batch Proposals Submitted");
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

  await screen.findByText("Batch Proposals Submitted");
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
