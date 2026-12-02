import { Router } from "express";
import { authMiddleware, AuthRequest } from "../middlewares/authMiddleware";
import { AuditController } from "../controllers/AuditController";
import { GetAssetHistory } from "../../application/services/GetAssetHistory";
import { GetUserHistory } from "../../application/services/GetUserHistory";
import { db } from "../../infrastructure/database/db";

const router = Router();

const getAssetHistory = new GetAssetHistory();
const getUserHistory = new GetUserHistory();

const auditController = new AuditController(getAssetHistory, getUserHistory);

router.get("/audit-logs", authMiddleware, async (_req, res) => {
  try {
    const rows = await db("audit_logs")
      .select(
        "id",
        "occurred_at",
        "user_name",
        "action",
        "table_name",
        "record_id",
        "ip_address"
      )
      .orderBy("occurred_at", "desc")
      .limit(200);

    return res.status(200).json(rows);
  } catch (error) {
    console.error("AUDIT LOGS ERROR:", error);
    return res.status(500).json({
      success: false,
      error: { code: "INTERNAL_ERROR", message: "Could not load audit logs" },
    });
  }
});

router.get("/audit/assets/:tag", authMiddleware, (req, res) => {
  return auditController.getAssetHistory(req, res);
});

router.get("/audit/user/:email", authMiddleware, (req, res) => {
  return auditController.getUserHistory(req, res);
});

// The sign-out is recorded against the token's owner, never an email from the body.
router.post("/audit/logout", authMiddleware, async (req: AuthRequest, res) => {
  try {
    const email = req.user!.email;
    await db("audit_logs").insert({
      user_name: email,
      action: "Logout",
      table_name: "users",
      record_id: email,
      ip_address: req.ip || null,
    });
    return res.status(200).json({ success: true });
  } catch (error) {
    console.error("LOGOUT AUDIT ERROR:", error);
    return res.status(500).json({
      success: false,
      error: { code: "AUDIT_FAILED", message: "Could not record sign out" },
    });
  }
});

export default router;
