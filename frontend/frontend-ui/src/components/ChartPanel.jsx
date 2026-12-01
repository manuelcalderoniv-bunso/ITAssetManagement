import { useEffect, useState } from "react";
import {
  PieChart, Pie, Cell, ResponsiveContainer, Tooltip, Legend,
  BarChart, Bar, XAxis, YAxis, CartesianGrid,
  LineChart, Line,
} from "recharts";
import { apiGet, unwrapList } from "../api/client";
import WarrantyWatch from "./WarrantyWatch";

const CATEGORY_COLORS = [
  "#2563eb", "#16a34a", "#ea580c", "#9333ea",
  "#0891b2", "#f59e0b", "#dc2626", "#64748b",
];

const tooltipStyle = {
  background: "#1a2540",
  color: "#e2e8f0",
  borderRadius: 10,
  border: "1px solid var(--line)",
  boxShadow: "0 4px 16px rgba(0,0,0,.45)",
  fontSize: 13,
};

function Panel({ title, loading, empty, children }) {
  return (
    <div className="panel fade-up">
      <h3>{title}</h3>
      {loading ? (
        <div className="skeleton" style={{ height: 260, borderRadius: 12 }} />
      ) : empty ? (
        <div className="state-empty">No data to display.</div>
      ) : (
        children
      )}
    </div>
  );
}

export default function ChartPanel() {
  const [byCategory, setByCategory] = useState([]);
  const [byDept, setByDept] = useState([]);
  const [expiry, setExpiry] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const [c, d, e] = await Promise.all([
          apiGet("/dashboard/by-category"),
          apiGet("/dashboard/by-department"),
          apiGet("/dashboard/warranty-expiry"),
        ]);
        setByCategory(unwrapList(c));
        setByDept(unwrapList(d));
        setExpiry(Array.isArray(e) ? e : []);
      } catch {
        // charts are non-critical: panels stay empty, the Dashboard survives
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const totalAssets = byCategory.reduce((sum, r) => sum + r.value, 0);

  return (
    <>
      <div className="section">
        <Panel title="Assets by Category" loading={loading} empty={byCategory.length === 0}>
          <ResponsiveContainer width="100%" height={280}>
            <PieChart>
              <Pie
                data={byCategory}
                dataKey="value"
                nameKey="name"
                innerRadius={62}
                outerRadius={104}
                paddingAngle={2}
                stroke="#121b2f"
                strokeWidth={2}
              >
                {byCategory.map((_, i) => (
                  <Cell key={i} fill={CATEGORY_COLORS[i % CATEGORY_COLORS.length]} />
                ))}
              </Pie>
              <Tooltip contentStyle={tooltipStyle} />
              <Legend verticalAlign="bottom" iconType="circle" wrapperStyle={{ fontSize: 12.5 }} />
            </PieChart>
          </ResponsiveContainer>
          <div style={{ textAlign: "center", fontSize: 13, color: "#94a3b8" }}>
            {totalAssets} assets across {byCategory.length} categories
          </div>
        </Panel>

        <Panel title="Assets by Department" loading={loading} empty={byDept.length === 0}>
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={byDept} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#26334d" vertical={false} />
              <XAxis
                dataKey="name"
                tick={{ fontSize: 11.5, fill: "#94a3b8" }}
                interval={0}
                angle={-25}
                textAnchor="end"
                height={64}
              />
              <YAxis tick={{ fontSize: 12, fill: "#94a3b8" }} allowDecimals={false} />
              <Tooltip contentStyle={tooltipStyle} cursor={{ fill: "rgba(148,163,184,.12)" }} />
              <Bar dataKey="value" fill="#2563eb" radius={[6, 6, 0, 0]} maxBarSize={46} />
            </BarChart>
          </ResponsiveContainer>
        </Panel>
      </div>

      <div className="section">
        <Panel
          title="Warranties Expiring — Next 12 Months"
          loading={loading}
          empty={expiry.length === 0}
        >
          <ResponsiveContainer width="100%" height={260}>
            <LineChart data={expiry} margin={{ top: 12, right: 16, left: -18, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#26334d" vertical={false} />
              <XAxis dataKey="month" tick={{ fontSize: 12, fill: "#94a3b8" }} />
              <YAxis tick={{ fontSize: 12, fill: "#94a3b8" }} allowDecimals={false} />
              <Tooltip contentStyle={tooltipStyle} />
              <Line
                type="monotone"
                dataKey="total"
                stroke="#ea580c"
                strokeWidth={3}
                dot={{ r: 5, fill: "#ea580c", strokeWidth: 2, stroke: "#121b2f" }}
                activeDot={{ r: 7 }}
              />
            </LineChart>
          </ResponsiveContainer>
        </Panel>

        <WarrantyWatch />
      </div>
    </>
  );
}
