import { Router } from "express";
import { authMiddleware, requireRole, IT_ROLES } from "../middlewares/authMiddleware";
import { AssetController } from "../controllers/AssetController";
import { AssignAsset } from "../../application/services/AssignAsset";
import { CreateAsset } from "../../application/services/CreateAsset";
import { GetAssets } from "../../application/services/GetAssets";
import { GetAssetByTag } from "../../application/services/GetAssetByTag";
import { UpdateAsset } from "../../application/services/UpdateAsset";
import { DeleteAsset } from "../../application/services/DeleteAsset";
import { KnexAssetRepository } from "../../infrastructure/repositories/KnexAssetRepository";

/** Roles that may create, edit, assign or delete assets. Every signed-in role may read them. */
export const ASSET_WRITE_ROLES = IT_ROLES;

const router = Router();

const assetRepository = new KnexAssetRepository();

const assetController = new AssetController(
  new CreateAsset(assetRepository),
  new GetAssets(assetRepository),
  new GetAssetByTag(assetRepository),
  new UpdateAsset(assetRepository),
  new DeleteAsset(assetRepository),
  new AssignAsset(),
);

router.use("/assets", authMiddleware);
const canWrite = requireRole(...ASSET_WRITE_ROLES);

/**
 * @swagger
 * /api/assets:
 *   get:
 *     summary: Get all assets
 *     tags:
 *       - Assets
 */
router.get("/assets", (req, res) => assetController.getAll(req, res));

/**
 * @swagger
 * /api/assets:
 *   post:
 *     summary: Create asset
 *     tags:
 *       - Assets
 */
router.post("/assets", canWrite, (req, res) => assetController.create(req, res));

/**
 * @swagger
 * /api/assets/tag/{tag}:
 *   get:
 *     summary: Get asset by tag
 *     tags:
 *       - Assets
 */
router.get("/assets/tag/:tag", (req, res) => assetController.getByTag(req, res));

/**
 * @swagger
 * /api/assets/{tag}:
 *   put:
 *     summary: Update asset
 *     tags:
 *       - Assets
 */
router.put("/assets/:tag", canWrite, (req, res) => assetController.update(req, res));

/**
 * @swagger
 * /api/assets/{tag}/assign:
 *   post:
 *     summary: Assign asset to an employee
 *     tags:
 *       - Assets
 */
router.post("/assets/:tag/assign", canWrite, (req, res) => assetController.assign(req, res));

/**
 * @swagger
 * /api/assets/{tag}:
 *   delete:
 *     summary: Delete asset
 *     tags:
 *       - Assets
 */
router.delete("/assets/:tag", canWrite, (req, res) => assetController.delete(req, res));

export default router;
