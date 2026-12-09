import { Router } from "express";
import { formatNaira } from "./utils/money.js";

export const orders = Router();

orders.get("/:id", (req, res) => {
  res.json({ id: req.params.id, total: formatNaira(250000) });
});
