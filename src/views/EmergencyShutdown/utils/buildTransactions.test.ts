import { expect, test } from "vitest";
import { CHAIN_NAME_TO_ID, EMERGENCY_COMPONENTS } from "@/generated/emergency";
import { buildTransactions } from "./buildTransactions.ts";

const cases = EMERGENCY_COMPONENTS.flatMap((component) =>
  component.availableOn.map((chain) => ({ id: component.id, chain, component })),
);

// Codegen can add an ABI key, contract or token that the app does not handle yet.
test.each(cases)("builds the shutdown calls of $id on $chain", ({ component, chain }) => {
  const transactions = buildTransactions([component], CHAIN_NAME_TO_ID[chain]);

  expect(transactions).toHaveLength(component.calls.length);
});
