import { MockPrintProvider } from "./mock";
import { TEST_PRINTER, type PrintOrderState } from "./types";

/**
 * The printer of test orders (placed with a test coupon, lib/coupons): it prints nothing, sends nothing and
 * calls nobody. An order names its printer when it is placed and every later step asks that one, so a test
 * order never gets to Lulu. It moves from "with the printer" to "delivered" one step each `stepSeconds`,
 * so the order page and its emails can be tried to the end.
 */
export class PracticePrinter extends MockPrintProvider {
  override readonly name: string = TEST_PRINTER;

  override async getOrderStatus(id: string): Promise<PrintOrderState> {
    const s = await super.getOrderStatus(id);
    // No page to follow a parcel that doesn't exist.
    return { ...s, trackingUrl: undefined, ...(s.trackingNumber ? { trackingNumber: s.trackingNumber.replace("MOCK", "TEST") } : {}) };
  }

  /** It tells us nothing by itself, so whatever comes in its name isn't from it. */
  override async handleWebhook(): Promise<PrintOrderState | null> {
    return null;
  }
}
