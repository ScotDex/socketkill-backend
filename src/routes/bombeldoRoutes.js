const express = require("express");
const bombeldoTotals = require("../services/bombeldoTotals");

const MONTH = /^\d{4}-\d{2}$/;

module.exports = () => {
  const router = express.Router();

  router.get("/api/bombeldo/totals", async (req, res) => {
    res.set("Cache-Control", "no-store");

    const month = String(req.query.month ?? "");
    if (!MONTH.test(month)) {
      return res.status(400).json({ error: "Invalid month. Use YYYY-MM." });
    }

    try {
      const doc = await bombeldoTotals.getMonth(month);
      if (!doc) return res.status(404).json({ error: "No data for month." });
      res.json(doc);
    } catch (err) {
      console.error(`[BOMBELDO TOTALS] Read failed for ${month}: ${err.message}`);
      res.status(500).json({ error: "Internal error" });
    }
  });

  return router;
};