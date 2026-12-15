import { describe, expect, it } from "vitest";
import { readBalanceTransferDraft } from "./balanceTransferDraft";

describe("balance transfer drafts", () => {
  it("restores the selected recipient and custom amount mode", () => {
    expect(
      readBalanceTransferDraft(
        {
          sourceServiceId: "service-1",
          targetServiceId: "service-2",
          quantity: "1",
          mode: "amount",
          customAmount: "1250.50",
          targetClientId: "client-2",
          targetClientName: "Иванов Иван",
          comment: "Перенос",
        },
        "client-1",
        "Петров Пётр",
      ),
    ).toEqual({
      sourceServiceId: "service-1",
      targetServiceId: "service-2",
      quantity: "1",
      mode: "amount",
      customAmount: "1250.50",
      targetClientId: "client-2",
      targetClientName: "Иванов Иван",
      comment: "Перенос",
    });
  });

  it("keeps older drafts usable with the current client as recipient", () => {
    expect(
      readBalanceTransferDraft({ quantity: "2", comment: "" }, "client-1", "Петров Пётр"),
    ).toMatchObject({ mode: "quantity", customAmount: "", targetClientId: "client-1" });
  });
});
