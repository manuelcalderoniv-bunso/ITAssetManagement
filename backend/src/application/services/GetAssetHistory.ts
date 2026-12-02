import { db } from "../../infrastructure/database/db";

export class GetAssetHistory {

  async execute(
    assetTag: string
  ): Promise<any[]> {


    const history = await db("audit_logs")
      .select("*")
      .where("record_id", assetTag);


    return history;
  }
}