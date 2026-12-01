// UI-side role rules. This only controls what is VISIBLE; the server (requireRole)
// is the real gate. Keep these lists in step with backend PRL_ROLES / PRL_FULL_ROLES.

export const ROLES = {
  SUPER_ADMIN: "Super Admin",
  IT_ADMIN: "IT Administrator",
  IT_MANAGER: "IT Manager",
  IT_SUPPORT: "IT Support",
  VIEWER: "Viewer",
  PROCUREMENT: "Procurement",
};

// Must match the routes in App.jsx.
export const PRL_PATH = "/procurement";
export const RECEIVING_PATH = "/receiving";
export const RFQ_PATH = "/rfq";

const PUBLIC_PATHS = ["/login"];

// Roles that may mark a request Delivered / Cancelled (mirrors backend PRL_FULL_ROLES).
const PRL_FULL_ROLES = [ROLES.PROCUREMENT, ROLES.IT_MANAGER, ROLES.IT_ADMIN, ROLES.SUPER_ADMIN];

// Mirror the backend: PRL_ROLES in procurementRoutes.ts and RR_ROLES / RR_FULL_ROLES in receivingRoutes.ts.
const PRL_ROLES = [...PRL_FULL_ROLES, ROLES.IT_SUPPORT];
const RECEIVING_FULL_ROLES = [ROLES.IT_MANAGER, ROLES.IT_ADMIN, ROLES.SUPER_ADMIN];
const RECEIVING_ROLES = [ROLES.IT_SUPPORT, ...RECEIVING_FULL_ROLES];

const isUnder = (pathname, base) => pathname === base || pathname.startsWith(base + "/");

export function canAccessPath(role, pathname) {
  if (PUBLIC_PATHS.includes(pathname)) return true;
  if (!role || !Object.values(ROLES).includes(role)) return false; // default deny
  if (isUnder(pathname, PRL_PATH) || isUnder(pathname, RFQ_PATH)) return PRL_ROLES.includes(role);
  if (isUnder(pathname, RECEIVING_PATH)) return RECEIVING_ROLES.includes(role);
  // Procurement sees a Dashboard with the PRL only.
  if (role === ROLES.PROCUREMENT) return pathname === "/";
  return true;
}

export function homePathFor() {
  return "/";
}

export const isProcurementOnly = (role) => role === ROLES.PROCUREMENT;

/** The notification bell reads assets, storage, licences and warranties, so Procurement does not get it. */
export const canSeeAlerts = (role) => role !== ROLES.PROCUREMENT;

/** Award or cancel a request for quotation (same people who may deliver or cancel a purchase request). */
export const canDecideRfq = (role) => PRL_FULL_ROLES.includes(role);

/** Return or receive a receiving report. */
export const canReceive = (role) => RECEIVING_FULL_ROLES.includes(role);

export function canTransitionPrl(role) {
  return PRL_FULL_ROLES.includes(role);
}

// Sidebar: keep only the items (and sub-items) the role may open.
export function filterNavForRole(nav, role) {
  return nav.reduce((out, it) => {
    if (it.children) {
      const children = it.children.filter((c) => canAccessPath(role, c.path));
      if (children.length) out.push({ ...it, children });
    } else if (canAccessPath(role, it.to)) {
      out.push(it);
    }
    return out;
  }, []);
}
