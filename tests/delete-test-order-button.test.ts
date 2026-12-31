import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { isValidElement, type ReactElement, type ReactNode } from "react";

// The component's hooks run in a small stand-in for React (tests/hookHarness.ts): there is no browser here.
const harness = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import("./hookHarness").makeHookHarness> }));
vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  const hook = <K extends "useState" | "useRef" | "useEffect">(k: K) => ((...args: unknown[]) => (harness.current!.hooks[k] as (...a: unknown[]) => unknown)(...args)) as unknown as (typeof real)[K];
  return { ...real, useState: hook("useState"), useRef: hook("useRef"), useEffect: hook("useEffect") };
});
// The server action itself has its own tests (tests/delete-test-order.test.ts).
const action = vi.hoisted(() => async (_fd: FormData) => {});
vi.mock("@/app/admin/orders/actions", () => ({ deleteTestOrderAction: action }));

import { makeHookHarness } from "./hookHarness";
import { DeleteTestOrder } from "@/app/admin/orders/DeleteTestOrder";

beforeEach(() => {
  harness.current = makeHookHarness();
});
afterEach(() => {
  harness.current?.unmount();
});

const draw = () => harness.current!.render(DeleteTestOrder, { orderId: "order_1", back: "/admin/orders?status=created" }) as ReactElement;
const html = (el: ReactElement) => renderToStaticMarkup(el);

/** The element in the drawn tree with this data-testid (the component's own elements, not its children's). */
function byTestId(node: ReactNode, id: string): ReactElement<{ onClick?: () => void; ref?: { current: unknown } }> | null {
  if (Array.isArray(node)) {
    for (const n of node) {
      const found = byTestId(n, id);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const props = node.props as { "data-testid"?: string; children?: ReactNode };
  if (props["data-testid"] === id) return node as ReactElement<{ onClick?: () => void; ref?: { current: unknown } }>;
  return byTestId(props.children, id);
}

describe("Delete test order (app/admin/orders/DeleteTestOrder.tsx)", () => {
  it("asks again before deleting, says what stays as it is, and can be backed out of", () => {
    const first = draw();
    const one = html(first);
    expect(one).toContain("Delete test order");
    expect(one).not.toContain("Yes, delete it");
    expect(one).not.toContain("<form");

    byTestId(first, "delete-test-order")!.props.onClick!();
    const second = draw();
    const two = html(second);
    expect(two).toContain('data-testid="delete-test-order-confirm"');
    // Verb first, three words at most (BRAND.md): the note above already names the test order.
    expect(two).toContain(">Yes, delete it</button>");
    expect(two).toMatch(/Its book stays as it is/);
    expect(two).toMatch(/Nothing changes at the printer or with Stripe\. If this order went to Lulu&#x27;s live printer, its book is still printed and billed\./);
    // The form names the order and where a refusal goes back to.
    expect(two).toContain('name="orderId" value="order_1"');
    expect(two).toContain('name="back" value="/admin/orders?status=created"');
    // A warning note and quiet buttons: never persimmon.
    expect(two).toContain("ss-note--warn");
    expect(two).not.toMatch(/ss-btn--(primary|danger)/);
    // No dashes of either long kind in the words.
    expect(two).not.toMatch(/[\u2013\u2014]/);

    byTestId(second, "keep-test-order")!.props.onClick!();
    expect(html(draw())).not.toContain("Yes, delete it");
  });

  it("moves focus to the step that opens, and back to Delete test order after Keep it, never on the first draw", () => {
    const focused: string[] = [];
    const first = draw();
    const opener = byTestId(first, "delete-test-order")!;
    // There is no browser here: the refs get stand-ins that note where focus went.
    opener.props.ref!.current = { focus: () => focused.push("opener") };
    expect(focused).toEqual([]);
    opener.props.onClick!();
    const second = draw();
    const panel = byTestId(second, "delete-test-order-confirm")!;
    expect(html(second)).toContain('tabindex="-1"');
    panel.props.ref!.current = { focus: () => focused.push("panel") };
    byTestId(second, "keep-test-order")!.props.onClick!();
    draw();
    expect(focused).toEqual(["opener"]);
    byTestId(draw(), "delete-test-order")!.props.onClick!();
    draw();
    expect(focused).toEqual(["opener", "panel"]);
  });
});
