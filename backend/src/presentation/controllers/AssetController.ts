import { Request, Response } from "express";
import { AssignAsset } from "../../application/services/AssignAsset";
import { CreateAuditLog } from "../../application/services/CreateAuditLog";
import { CreateAsset } from "../../application/services/CreateAsset";
import { GetAssets } from "../../application/services/GetAssets";
import { GetAssetByTag } from "../../application/services/GetAssetByTag";
import { UpdateAsset } from "../../application/services/UpdateAsset";
import { DeleteAsset } from "../../application/services/DeleteAsset";
import { AuthRequest } from "../middlewares/authMiddleware";

/** The signed-in user's email, set by authMiddleware. Every asset route requires a login. */
const actorOf = (req: Request): string => (req as AuthRequest).user!.email;

function failure(res: Response, status: number, code: string, message: string): Response {
  return res.status(status).json({ success: false, error: { code, message }, message });
}

function serverError(res: Response, label: string, error: unknown): Response {
  console.error(`${label} failed:`, error);
  return failure(res, 500, "INTERNAL_ERROR", `${label} failed`);
}

export class AssetController {
  private auditLog = new CreateAuditLog();

  constructor(
    private readonly createAsset: CreateAsset,
    private readonly getAssets: GetAssets,
    private readonly getAssetByTag: GetAssetByTag,
    private readonly updateAsset: UpdateAsset,
    private readonly deleteAsset: DeleteAsset,
    private readonly assignAsset: AssignAsset
  ) {}

  async create(req: Request, res: Response): Promise<Response> {
    const actor = actorOf(req);
    try {
      const asset = await this.createAsset.execute({ ...req.body, createdBy: actor });
      await this.auditLog.execute(actor, "Create", "assets", req.body.assetTag, null, req.body, req.ip || "");
      return res.status(201).json({ success: true, data: asset.data });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message === "Asset Tag already exists") return failure(res, 409, "ASSET_TAG_EXISTS", message);
      if (/ is required$/.test(message)) return failure(res, 400, "VALIDATION_ERROR", message);
      return serverError(res, "Create asset", error);
    }
  }

  async getAll(_req: Request, res: Response): Promise<Response> {
    try {
      const assets = await this.getAssets.execute();
      return res.status(200).json(assets.map((a) => a.data));
    } catch (error) {
      return serverError(res, "Load assets", error);
    }
  }

  async getByTag(req: Request, res: Response): Promise<Response> {
    try {
      const asset = await this.getAssetByTag.execute(req.params.tag as string);
      if (!asset) return failure(res, 404, "NOT_FOUND", "Asset not found");
      return res.status(200).json(asset);
    } catch (error) {
      return serverError(res, "Load asset", error);
    }
  }

  async update(req: Request, res: Response): Promise<Response> {
    if (!req.body?.status) return failure(res, 400, "VALIDATION_ERROR", "Status is required");
    const actor = actorOf(req);
    const tag = req.params.tag as string;
    try {
      const oldAsset = await this.getAssetByTag.execute(tag);
      if (!oldAsset) return failure(res, 404, "NOT_FOUND", "Asset not found");
      await this.updateAsset.execute(tag, req.body.status, actor);
      await this.auditLog.execute(actor, "Edit", "assets", tag, oldAsset, { status: req.body.status }, req.ip || "");
      return res.status(200).json({ success: true, message: "Asset updated successfully" });
    } catch (error) {
      return serverError(res, "Update asset", error);
    }
  }

  async delete(req: Request, res: Response): Promise<Response> {
    const actor = actorOf(req);
    const tag = req.params.tag as string;
    try {
      const oldAsset = await this.getAssetByTag.execute(tag);
      if (!oldAsset) return failure(res, 404, "NOT_FOUND", "Asset not found");
      await this.deleteAsset.execute(tag);
      await this.auditLog.execute(actor, "Delete", "assets", tag, oldAsset, null, req.ip || "");
      return res.status(200).json({ success: true, message: "Asset deleted successfully" });
    } catch (error) {
      return serverError(res, "Delete asset", error);
    }
  }

  async assign(req: Request, res: Response): Promise<Response> {
    const actor = actorOf(req);
    try {
      await this.assignAsset.execute({
        assetTag: req.params.tag as string,
        employeeName: req.body.employeeName,
        department: req.body.department,
        assignedBy: actor,
      });
      return res.status(200).json({ success: true, message: "Asset assigned successfully" });
    } catch (error) {
      return serverError(res, "Assign asset", error);
    }
  }
}
