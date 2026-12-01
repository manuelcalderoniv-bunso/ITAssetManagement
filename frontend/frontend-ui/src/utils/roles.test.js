import { describe, it, expect } from "vitest";
import { ROLES, canSeeAlerts, PRL_PATH, RFQ_PATH, canDecideRfq, RECEIVING_PATH, canReceive, canAccessPath, homePathFor, canTransitionPrl, filterNavForRole, isProcurementOnly } from "./roles";

const NAV = [
  { to: "/", label: "Dashboard" },
  { key: "assets", label: "Assets", children: [{ label: "All", path: "/assets" }] },
  { to: PRL_PATH, label: "Purchase Request Log" },
  { to: "/auditlogs", label: "Audit Logs" },
];

describe("roles", () => {
  it("Procurement can open only the Dashboard (PRL view) and the PRL", () => {
    expect(canAccessPath(ROLES.PROCUREMENT, "/")).toBe(true);
    expect(canAccessPath(ROLES.PROCUREMENT, PRL_PATH)).toBe(true);
    expect(canAccessPath(ROLES.PROCUREMENT, PRL_PATH + "/12")).toBe(true);
    for (const p of ["/assets", "/auditlogs", "/spare", PRL_PATH + "x"]) {
      expect(canAccessPath(ROLES.PROCUREMENT, p)).toBe(false);
    }
    expect(homePathFor(ROLES.PROCUREMENT)).toBe("/");
    expect(isProcurementOnly(ROLES.PROCUREMENT)).toBe(true);
    expect(isProcurementOnly(ROLES.IT_SUPPORT)).toBe(false);
  });

  it("other known roles keep full UI access", () => {
    for (const r of [ROLES.SUPER_ADMIN, ROLES.IT_ADMIN, ROLES.IT_MANAGER, ROLES.IT_SUPPORT]) {
      expect(canAccessPath(r, "/assets")).toBe(true);
      expect(canAccessPath(r, PRL_PATH)).toBe(true);
      expect(homePathFor(r)).toBe("/");
    }
  });

  it("unknown or missing role is denied, /login stays public", () => {
    expect(canAccessPath(undefined, "/")).toBe(false);
    expect(canAccessPath("procurement", PRL_PATH)).toBe(false);
    expect(canAccessPath(undefined, "/login")).toBe(true);
  });

  it("IT Support cannot deliver/cancel, others can", () => {
    expect(canTransitionPrl(ROLES.IT_SUPPORT)).toBe(false);
    expect(canTransitionPrl(ROLES.PROCUREMENT)).toBe(true);
  });

  it("sidebar shows Dashboard and PRL to Procurement, nothing else", () => {
    expect(filterNavForRole(NAV, ROLES.PROCUREMENT).map((i) => i.label)).toEqual(["Dashboard", "Purchase Request Log"]);
    expect(filterNavForRole(NAV, ROLES.IT_SUPPORT)).toHaveLength(4);
    expect(filterNavForRole(NAV, undefined)).toHaveLength(0);
  });

  it("Receiving is for IT staff only, and Viewer cannot open the PRL either", () => {
    for (const r of [ROLES.IT_SUPPORT, ROLES.IT_MANAGER, ROLES.IT_ADMIN, ROLES.SUPER_ADMIN]) {
      expect(canAccessPath(r, RECEIVING_PATH)).toBe(true);
    }
    expect(canAccessPath(ROLES.PROCUREMENT, RECEIVING_PATH)).toBe(false);
    expect(canAccessPath(ROLES.VIEWER, RECEIVING_PATH)).toBe(false);
    expect(canAccessPath(ROLES.VIEWER, PRL_PATH)).toBe(false);
    expect(canAccessPath(ROLES.VIEWER, "/assets")).toBe(true);
    expect(canReceive(ROLES.IT_SUPPORT)).toBe(false);
    expect(canReceive(ROLES.IT_MANAGER)).toBe(true);
  });

  it("Procurement can open the RFQ but not Receiving; Viewer cannot open the RFQ", () => {
    expect(canAccessPath(ROLES.PROCUREMENT, RFQ_PATH)).toBe(true);
    expect(canAccessPath(ROLES.PROCUREMENT, RECEIVING_PATH)).toBe(false);
    expect(canAccessPath(ROLES.IT_SUPPORT, RFQ_PATH)).toBe(true);
    expect(canAccessPath(ROLES.VIEWER, RFQ_PATH)).toBe(false);
    expect(canDecideRfq(ROLES.IT_SUPPORT)).toBe(false);
    expect(canDecideRfq(ROLES.PROCUREMENT)).toBe(true);
  });

  it("the Procurement group keeps only the pages a role may open", () => {
    const grouped = [
      { to: "/", label: "Dashboard" },
      { key: "procurement", label: "Procurement", children: [
        { label: "Purchase Request Log", path: PRL_PATH },
        { label: "Request for Quotation", path: RFQ_PATH },
        { label: "Receiving Management", path: RECEIVING_PATH },
      ] },
    ];
    const names = (role) => filterNavForRole(grouped, role).flatMap((i) => (i.children ? i.children.map((c) => c.label) : [i.label]));
    expect(names(ROLES.PROCUREMENT)).toEqual(["Dashboard", "Purchase Request Log", "Request for Quotation"]);
    expect(names(ROLES.IT_SUPPORT)).toEqual(["Dashboard", "Purchase Request Log", "Request for Quotation", "Receiving Management"]);
    expect(names(ROLES.VIEWER)).toEqual(["Dashboard"]);
  });

  it("hides the notification bell from Procurement only", () => {
    expect(canSeeAlerts(ROLES.PROCUREMENT)).toBe(false);
    for (const r of [ROLES.SUPER_ADMIN, ROLES.IT_ADMIN, ROLES.IT_MANAGER, ROLES.IT_SUPPORT, ROLES.VIEWER]) expect(canSeeAlerts(r)).toBe(true);
  });
});
