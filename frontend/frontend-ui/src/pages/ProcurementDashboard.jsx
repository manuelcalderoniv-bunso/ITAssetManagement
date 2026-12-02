import PrlAnalytics from "../components/PrlAnalytics";

// Dashboard for the Procurement role: only the Purchase Request Log.
export default function ProcurementDashboard() {
  return (
    <>
      <h1>Procurement Dashboard</h1>
      <p className="page-sub">Status of your purchase requests: pending, delivered and cancelled.</p>
      <div className="section">
        <PrlAnalytics />
      </div>
    </>
  );
}
