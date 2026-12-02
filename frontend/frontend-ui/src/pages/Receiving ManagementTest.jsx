// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { apiGet, apiSend } from "../api/client";
import { getUser } from "../hooks/useAuth";
import ReceivingManagement from "./ReceivingManagement";

vi.mock("../api/client", () => ({
  apiGet: vi.fn(),
  apiSend: vi.fn(),
  unwrap: (p) => p?.data ?? p,
  unwrapList: (p) => (Array.isArray(p) ? p : []),
}));
vi.mock("../hooks/useAuth", () => ({ getUser: vi.fn() }));
const picture = vi.hoisted(() => ({ impl: null }));
vi.mock("../components/SignaturePad", async (importOriginal) => ({ ...(await importOriginal()), fileToPng: (...args) => picture.impl(...args) }));

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const LIST = [
  { id: 1, rrNo: "RR-2026-00001", supplier: "ETI", company: "DFPI", receivedBy: "Ivy", status: "Pending", dateReceived: "2026-11-10", prNo: "PR-2026-00005", lines: 2, pieces: 4, total: 81500 },
  { id: 2, rrNo: "RR-2026-00002", supplier: "Microphase", company: null, receivedBy: "Ivy", status: "Received", dateReceived: "2026-11-02", prNo: null, lines: 1, pieces: 1, total: 7000 },
];

const detail = (over = {}) => ({
  id: 1, rrNo: "RR-2026-00001", supplier: "ETI", company: "DFPI", prId: 5, prNo: "PR-2026-00005", dateReceived: "2026-11-10",
  receivedBy: "Ivy", status: "Pending", remarks: "Handle with care", returnReason: null, total: 81500,
  items: [
    { id: 11, description: "ThinkPad T14", assetType: "Laptop", category: "Laptop", manufacturer: "Lenovo", model: "T14", qty: 2, unitPrice: 40000, amount: 80000, tracked: true, department: null, serialRequired: true,
      units: [{ id: 101, serialNumber: "SN-1", assetTag: "LAP-013", assetId: null }, { id: 102, serialNumber: null, assetTag: null, assetId: null }] },
    { id: 12, description: "Wireless mouse", assetType: "Accessory", category: "Mouse", manufacturer: "Logitech", model: "M185", qty: 3, unitPrice: 500, amount: 1500, tracked: true, department: "Finance", serialRequired: false,
      units: [{ id: 103, serialNumber: null, assetTag: null, assetId: null }] },
  ],
  signatures: [{ role: "Received by", name: "Ivy Support", email: "support@x.com", image: PNG, signedAt: "2026-11-10T08:00:00Z" }],
  ...over,
});

let current = detail();
const setup = (role, path = "/receiving") => {
  getUser.mockReturnValue({ role, fullName: "Ivy Support" });
  render(<MemoryRouter initialEntries={[path]}><ReceivingManagement /></MemoryRouter>);
};

beforeEach(() => {
  cleanup();
  current = detail();
  apiSend.mockReset();
  apiGet.mockImplementation(async (url) => {
    if (url.startsWith("/receiving/reports?")) return LIST;
    if (url.startsWith("/receiving/reports/")) return { success: true, data: current };
    if (url === "/receiving/signature") return { success: true, data: { hasSignature: false, image: null } };
    if (url.startsWith("/procurement/requests")) return [{ id: 5, prNo: "PR-2026-00005", itemDescription: "Laptops" }];
    return [];
  });
  window.confirm = vi.fn(() => true);
});

describe("list", () => {
  it("shows the reports with counts and opens one", async () => {
    setup("IT Support");
    await waitFor(() => screen.getByText("RR-2026-00001"));
    expect(screen.getByText("Pending validation: 1")).toBeTruthy();
    expect(screen.getByText("Received: 1")).toBeTruthy();
    fireEvent.click(screen.getByText("RR-2026-00001"));
    await waitFor(() => screen.getByText("Serial numbers and asset tags"));
  });

  it("says the server is unreachable or the session expired instead of a blank page", async () => {
    apiGet.mockRejectedValue(new Error("Failed to fetch"));
    setup("IT Support");
    await waitFor(() => screen.getByText(/cannot reach the server/i));
    cleanup();
    apiGet.mockRejectedValue(new Error("GET /receiving/reports?status=all failed (401)"));
    setup("IT Support");
    await waitFor(() => screen.getByText(/session has expired/i));
  });
});

describe("detail by role", () => {
  it("IT Support can edit, send for review and sign but not return, receive or approve", async () => {
    setup("IT Support", "/receiving?rr=1");
    await waitFor(() => screen.getByText("Serial numbers and asset tags"));
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send for review" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Return" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Receive into inventory" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Sign" })).toHaveLength(1); // Checked by only
    expect(screen.getByRole("button", { name: "Sign again" })).toBeTruthy(); // Received by is already signed
  });

  it("a manager can also return, receive and sign as Approved by", async () => {
    setup("IT Manager", "/receiving?rr=1");
    await waitFor(() => screen.getByText("Serial numbers and asset tags"));
    expect(screen.getByRole("button", { name: "Return" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Receive into inventory" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Sign" })).toHaveLength(2);
  });

  it("a Received report is locked", async () => {
    current = detail({ status: "Received" });
    setup("IT Manager", "/receiving?rr=1");
    await waitFor(() => screen.getByText("Serial numbers and asset tags"));
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Receive into inventory" })).toBeNull();
    expect(screen.getByLabelText("Serial ThinkPad T14 1").disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Save serial numbers" })).toBeNull();
  });
});

describe("actions", () => {
  it("saves the serial numbers and asset tags that were typed", async () => {
    apiSend.mockResolvedValue({ success: true });
    setup("IT Support", "/receiving?rr=1");
    await waitFor(() => screen.getByLabelText("Serial ThinkPad T14 2"));
    fireEvent.change(screen.getByLabelText("Serial ThinkPad T14 2"), { target: { value: "SN-2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save serial numbers" }));
    await waitFor(() => expect(apiSend).toHaveBeenCalled());
    const [path, method, body] = apiSend.mock.calls[0];
    expect(path).toBe("/receiving/reports/1/units");
    expect(method).toBe("PUT");
    expect(body.units).toEqual([
      { id: 101, serialNumber: "SN-1", assetTag: "LAP-013" },
      { id: 102, serialNumber: "SN-2", assetTag: "" },
      { id: 103, serialNumber: "", assetTag: "" },
    ]);
  });

  it("receives into inventory after a confirmation and reports the new tags", async () => {
    apiSend.mockResolvedValue({ success: true, createdAssets: ["LAP-013", "LAP-014"], purchaseRequestDelivered: true });
    setup("IT Manager", "/receiving?rr=1");
    await waitFor(() => screen.getByRole("button", { name: "Receive into inventory" }));
    fireEvent.click(screen.getByRole("button", { name: "Receive into inventory" }));
    expect(window.confirm).toHaveBeenCalled();
    await waitFor(() => screen.getByText(/Added to inventory: LAP-013, LAP-014/));
    expect(screen.getByText(/PR-2026-00005 is now Delivered/)).toBeTruthy();
    expect(apiSend.mock.calls[0][0]).toBe("/receiving/reports/1/receive");
  });

  it("does nothing when the confirmation is declined", async () => {
    window.confirm = vi.fn(() => false);
    setup("IT Manager", "/receiving?rr=1");
    await waitFor(() => screen.getByRole("button", { name: "Receive into inventory" }));
    fireEvent.click(screen.getByRole("button", { name: "Receive into inventory" }));
    expect(apiSend).not.toHaveBeenCalled();
  });

  it("signs with the saved signature without sending an image", async () => {
    apiGet.mockImplementation(async (url) => {
      if (url.startsWith("/receiving/reports?")) return LIST;
      if (url.startsWith("/receiving/reports/")) return { success: true, data: current };
      if (url === "/receiving/signature") return { success: true, data: { hasSignature: true, image: PNG } };
      return [];
    });
    apiSend.mockResolvedValue({ success: true });
    setup("IT Support", "/receiving?rr=1");
    await waitFor(() => screen.getByRole("button", { name: "Sign" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign" }));
    await waitFor(() => screen.getByAltText("Your saved signature"));
    fireEvent.click(screen.getAllByRole("button", { name: "Sign" }).pop());
    await waitFor(() => expect(apiSend).toHaveBeenCalled());
    expect(apiSend.mock.calls[0]).toEqual(["/receiving/reports/1/sign", "POST", { role: "Checked by" }]);
  });
});

describe("print", () => {
  it("prints the report with serials, tags, the total and the signature picture", async () => {
    let html = "";
    window.open = vi.fn(() => ({ document: { write: (h) => (html += h), close: vi.fn() }, focus: vi.fn(), print: vi.fn() }));
    setup("IT Support", "/receiving?rr=1");
    await waitFor(() => screen.getByRole("button", { name: "Print" }));
    fireEvent.click(screen.getByRole("button", { name: "Print" }));
    expect(html).toContain('<meta charset="utf-8">'); // keeps the peso sign readable when printed
    expect(html).toContain("RECEIVING REPORT");
    expect(html).toContain("RR-2026-00001");
    expect(html).toContain("SN-1 (LAP-013)");
    expect(html).toContain("₱81,500.00");
    expect(html).toContain("For Finance");
    expect(html).toContain(`<img src="${PNG}"`);
    expect(html).toContain("APPROVED BY:");
  });

  it("follows the paper form: header fields, five columns, blank lines, total and signatures", async () => {
    let html = "";
    window.open = vi.fn(() => ({ document: { write: (h) => (html += h), close: vi.fn() }, focus: vi.fn(), print: vi.fn() }));
    setup("IT Support", "/receiving?rr=1");
    await waitFor(() => screen.getByRole("button", { name: "Print" }));
    fireEvent.click(screen.getByRole("button", { name: "Print" }));
    for (const label of ["SUPPLIER:", "COMPANY:", "CONTROL NO.:", "DATE:", "QUANTITY", "UNIT", "DESCRIPTION", "UNIT PRICE", "AMOUNT", "TOTAL", "RECEIVED BY:", "CHECKED BY:"]) {
      expect(html).toContain(label);
    }
    expect(html).toContain("<strong>DATE:</strong> 11/10/26"); // month/day/year like the paper form
    expect(html).toContain("size:landscape");
    expect(html.match(/<tr class="blank">/g)).toHaveLength(10); // 2 items + 10 blanks = 12 lines
    // the signature sits under RECEIVED BY, the unsigned ones stay empty
    expect(html.indexOf("RECEIVED BY:")).toBeLessThan(html.indexOf(PNG));
    expect(html.indexOf(PNG)).toBeLessThan(html.indexOf("CHECKED BY:"));
  });

  it("adds no blank lines beyond the form when there are many items", async () => {
    let html = "";
    window.open = vi.fn(() => ({ document: { write: (h) => (html += h), close: vi.fn() }, focus: vi.fn(), print: vi.fn() }));
    const base = detail().items[0];
    current = detail({ items: Array.from({ length: 14 }, (_, n) => ({ ...base, id: 200 + n, description: `Item ${n}`, units: [] })) });
    setup("IT Support", "/receiving?rr=1");
    await waitFor(() => screen.getByRole("button", { name: "Print" }));
    fireEvent.click(screen.getByRole("button", { name: "Print" }));
    expect(html.match(/<tr class="blank">/g)).toBeNull();
    expect(html).toContain("Item 13");
  });

  it("escapes text that could break the page", async () => {
    let html = "";
    window.open = vi.fn(() => ({ document: { write: (h) => (html += h), close: vi.fn() }, focus: vi.fn(), print: vi.fn() }));
    current = detail({ supplier: "<script>alert(1)</script>" });
    setup("IT Support", "/receiving?rr=1");
    await waitFor(() => screen.getByRole("button", { name: "Print" }));
    fireEvent.click(screen.getByRole("button", { name: "Print" }));
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
  });
});

describe("new report", () => {
  it("sends the items, the ordering department and the linked purchase request", async () => {
    apiSend.mockResolvedValue({ success: true, data: { id: 1 } });
    setup("IT Support");
    await waitFor(() => screen.getByText("RR-2026-00001"));
    fireEvent.click(screen.getByRole("button", { name: "+ New Receiving Report" }));
    await waitFor(() => screen.getByLabelText("Description 1"));

    fireEvent.change(screen.getByPlaceholderText("Supplier"), { target: { value: "ETI" } });
    fireEvent.change(screen.getByLabelText("Description 1"), { target: { value: "Wireless mouse" } });
    fireEvent.change(screen.getByLabelText("Type 1"), { target: { value: "Accessory" } });
    fireEvent.change(screen.getByLabelText("Category 1"), { target: { value: "Mouse" } });
    fireEvent.change(screen.getByLabelText("Brand 1"), { target: { value: "Logitech" } });
    fireEvent.change(screen.getByLabelText("Model 1"), { target: { value: "M185" } });
    fireEvent.change(screen.getByLabelText("Qty 1"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("Unit price 1"), { target: { value: "450" } });
    fireEvent.change(screen.getByLabelText("Department 1"), { target: { value: "Finance" } });
    fireEvent.change(screen.getByLabelText("Purchase request"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Report" }));

    await waitFor(() => expect(apiSend).toHaveBeenCalled());
    const [path, method, body] = apiSend.mock.calls[0];
    expect([path, method]).toEqual(["/receiving/reports", "POST"]);
    expect(body).toMatchObject({ supplier: "ETI", receivedBy: "Ivy Support", prId: 5 });
    expect(body.items[0]).toMatchObject({ description: "Wireless mouse", assetType: "Accessory", category: "Mouse", qty: 3, unitPrice: "450", department: "Finance", tracked: true });
  });

  it("refuses to save without a supplier or an item description", async () => {
    setup("IT Support");
    await waitFor(() => screen.getByText("RR-2026-00001"));
    fireEvent.click(screen.getByRole("button", { name: "+ New Receiving Report" }));
    await waitFor(() => screen.getByRole("button", { name: "Save Report" }));
    fireEvent.click(screen.getByRole("button", { name: "Save Report" }));
    expect(screen.getByText(/Supplier and Received by are required/)).toBeTruthy();
    expect(apiSend).not.toHaveBeenCalled();
  });
});

describe("signature upload", () => {
  const openUpload = async () => {
    setup("IT Support", "/receiving?rr=1");
    await waitFor(() => screen.getByRole("button", { name: "Sign" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign" })); // Checked by
    fireEvent.click(screen.getByRole("button", { name: "Upload a picture" }));
    return screen.getByLabelText("Signature picture");
  };
  const choose = (input) => fireEvent.change(input, { target: { files: [new File(["x"], "sig.jpg", { type: "image/jpeg" })] } });
  const confirm = () => screen.getAllByRole("button", { name: /^Sign(ing…)?$/ }).pop();

  beforeEach(() => { picture.impl = () => new Promise(() => {}); });

  it("shows that it is reading the picture, then the preview, then signs with it", async () => {
    let finish;
    picture.impl = () => new Promise((r) => { finish = r; });
    apiSend.mockResolvedValue({ success: true });
    const input = await openUpload();
    choose(input);
    await waitFor(() => screen.getByRole("status"));
    expect(screen.getByRole("status").textContent).toMatch(/Reading the picture/);
    expect(input.disabled).toBe(true);
    expect(confirm().disabled).toBe(true); // cannot sign with nothing yet

    finish("data:image/png;base64,SMALL");
    await waitFor(() => screen.getByAltText("Signature preview"));
    expect(screen.queryByRole("status")).toBeNull();

    fireEvent.click(confirm());
    await waitFor(() => expect(apiSend).toHaveBeenCalled());
    expect(apiSend.mock.calls[0]).toEqual(["/receiving/reports/1/sign", "POST", { role: "Checked by", image: "data:image/png;base64,SMALL", save: false }]);
    await waitFor(() => screen.getByText("Signed as Checked by."));
  });

  it("shows a problem with the picture inside the signing panel, not at the top of the page", async () => {
    picture.impl = async () => { throw new Error("No signature was found in the picture. Use dark ink on white paper."); };
    const input = await openUpload();
    choose(input);
    await waitFor(() => screen.getByText(/No signature was found/));
    expect(screen.getByText(/No signature was found/).closest("div").className).toBe("state-error");
    expect(apiSend).not.toHaveBeenCalled();
    expect(screen.queryByAltText("Signature preview")).toBeNull();
    expect(input.disabled).toBe(false); // free to choose another picture
  });

  it("explains a refused upload (413 or a dropped connection) and lets you try again", async () => {
    picture.impl = async () => "data:image/png;base64,SMALL";
    apiSend.mockRejectedValueOnce(new Error("POST /receiving/reports/1/sign failed (413)"));
    const input = await openUpload();
    choose(input);
    await waitFor(() => screen.getByAltText("Signature preview"));
    fireEvent.click(confirm());
    await waitFor(() => screen.getByText(/limit: "1mb"/));
    expect(confirm().disabled).toBe(false);

    apiSend.mockRejectedValueOnce(new Error("Failed to fetch"));
    fireEvent.click(confirm());
    await waitFor(() => expect(apiSend).toHaveBeenCalledTimes(2));
    await waitFor(() => screen.getByText(/limit: "1mb"/));
  });

  it("sends once even if Sign is pressed twice while it is working", async () => {
    picture.impl = async () => "data:image/png;base64,SMALL";
    apiSend.mockReturnValue(new Promise(() => {})); // the server is slow
    const input = await openUpload();
    choose(input);
    await waitFor(() => screen.getByAltText("Signature preview"));
    fireEvent.click(confirm());
    await waitFor(() => screen.getByRole("status"));
    expect(screen.getByRole("status").textContent).toMatch(/Signing/);
    fireEvent.click(confirm());
    fireEvent.click(confirm());
    expect(apiSend).toHaveBeenCalledTimes(1);
  });

  it("asks for a signature first when none was chosen", async () => {
    await openU// @vitest-environment jsdom
    import { describe, it, expect, vi, beforeEach } from "vitest";
    import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
    import { MemoryRouter } from "react-router-dom";
    import { apiGet, apiSend } from "../api/client";
    import { getUser } from "../hooks/useAuth";
    import ReceivingManagement from "./ReceivingManagement";
    
    vi.mock("../api/client", () => ({
      apiGet: vi.fn(),
      apiSend: vi.fn(),
      unwrap: (p) => p?.data ?? p,
      unwrapList: (p) => (Array.isArray(p) ? p : []),
    }));
    vi.mock("../hooks/useAuth", () => ({ getUser: vi.fn() }));
    const picture = vi.hoisted(() => ({ impl: null }));
    vi.mock("../components/SignaturePad", async (importOriginal) => ({ ...(await importOriginal()), fileToPng: (...args) => picture.impl(...args) }));
    
    const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    
    const LIST = [
      { id: 1, rrNo: "RR-2026-00001", supplier: "ETI", company: "DFPI", receivedBy: "Ivy", status: "Pending", dateReceived: "2026-11-10", prNo: "PR-2026-00005", lines: 2, pieces: 4, total: 81500 },
      { id: 2, rrNo: "RR-2026-00002", supplier: "Microphase", company: null, receivedBy: "Ivy", status: "Received", dateReceived: "2026-11-02", prNo: null, lines: 1, pieces: 1, total: 7000 },
    ];
    
    const detail = (over = {}) => ({
      id: 1, rrNo: "RR-2026-00001", supplier: "ETI", company: "DFPI", prId: 5, prNo: "PR-2026-00005", dateReceived: "2026-11-10",
      receivedBy: "Ivy", status: "Pending", remarks: "Handle with care", returnReason: null, total: 81500,
      items: [
        { id: 11, description: "ThinkPad T14", assetType: "Laptop", category: "Laptop", manufacturer: "Lenovo", model: "T14", qty: 2, unitPrice: 40000, amount: 80000, tracked: true, department: null, serialRequired: true,
          units: [{ id: 101, serialNumber: "SN-1", assetTag: "LAP-013", assetId: null }, { id: 102, serialNumber: null, assetTag: null, assetId: null }] },
        { id: 12, description: "Wireless mouse", assetType: "Accessory", category: "Mouse", manufacturer: "Logitech", model: "M185", qty: 3, unitPrice: 500, amount: 1500, tracked: true, department: "Finance", serialRequired: false,
          units: [{ id: 103, serialNumber: null, assetTag: null, assetId: null }] },
      ],
      signatures: [{ role: "Received by", name: "Ivy Support", email: "support@x.com", image: PNG, signedAt: "2026-11-10T08:00:00Z" }],
      ...over,
    });
    
    let current = detail();
    const setup = (role, path = "/receiving") => {
      getUser.mockReturnValue({ role, fullName: "Ivy Support" });
      render(<MemoryRouter initialEntries={[path]}><ReceivingManagement /></MemoryRouter>);
    };
    
    beforeEach(() => {
      cleanup();
      current = detail();
      apiSend.mockReset();
      apiGet.mockImplementation(async (url) => {
        if (url.startsWith("/receiving/reports?")) return LIST;
        if (url.startsWith("/receiving/reports/")) return { success: true, data: current };
        if (url === "/receiving/signature") return { success: true, data: { hasSignature: false, image: null } };
        if (url.startsWith("/procurement/requests")) return [{ id: 5, prNo: "PR-2026-00005", itemDescription: "Laptops" }];
        return [];
      });
      window.confirm = vi.fn(() => true);
    });
    
    describe("list", () => {
      it("shows the reports with counts and opens one", async () => {
        setup("IT Support");
        await waitFor(() => screen.getByText("RR-2026-00001"));
        expect(screen.getByText("Pending validation: 1")).toBeTruthy();
        expect(screen.getByText("Received: 1")).toBeTruthy();
        fireEvent.click(screen.getByText("RR-2026-00001"));
        await waitFor(() => screen.getByText("Serial numbers and asset tags"));
      });
    
      it("says the server is unreachable or the session expired instead of a blank page", async () => {
        apiGet.mockRejectedValue(new Error("Failed to fetch"));
        setup("IT Support");
        await waitFor(() => screen.getByText(/cannot reach the server/i));
        cleanup();
        apiGet.mockRejectedValue(new Error("GET /receiving/reports?status=all failed (401)"));
        setup("IT Support");
        await waitFor(() => screen.getByText(/session has expired/i));
      });
    });
    
    describe("detail by role", () => {
      it("IT Support can edit, send for review and sign but not return, receive or approve", async () => {
        setup("IT Support", "/receiving?rr=1");
        await waitFor(() => screen.getByText("Serial numbers and asset tags"));
        expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Send for review" })).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Return" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Receive into inventory" })).toBeNull();
        expect(screen.getAllByRole("button", { name: "Sign" })).toHaveLength(1); // Checked by only
        expect(screen.getByRole("button", { name: "Sign again" })).toBeTruthy(); // Received by is already signed
      });
    
      it("a manager can also return, receive and sign as Approved by", async () => {
        setup("IT Manager", "/receiving?rr=1");
        await waitFor(() => screen.getByText("Serial numbers and asset tags"));
        expect(screen.getByRole("button", { name: "Return" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Receive into inventory" })).toBeTruthy();
        expect(screen.getAllByRole("button", { name: "Sign" })).toHaveLength(2);
      });
    
      it("a Received report is locked", async () => {
        current = detail({ status: "Received" });
        setup("IT Manager", "/receiving?rr=1");
        await waitFor(() => screen.getByText("Serial numbers and asset tags"));
        expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Receive into inventory" })).toBeNull();
        expect(screen.getByLabelText("Serial ThinkPad T14 1").disabled).toBe(true);
        expect(screen.queryByRole("button", { name: "Save serial numbers" })).toBeNull();
      });
    });
    
    describe("actions", () => {
      it("saves the serial numbers and asset tags that were typed", async () => {
        apiSend.mockResolvedValue({ success: true });
        setup("IT Support", "/receiving?rr=1");
        await waitFor(() => screen.getByLabelText("Serial ThinkPad T14 2"));
        fireEvent.change(screen.getByLabelText("Serial ThinkPad T14 2"), { target: { value: "SN-2" } });
        fireEvent.click(screen.getByRole("button", { name: "Save serial numbers" }));
        await waitFor(() => expect(apiSend).toHaveBeenCalled());
        const [path, method, body] = apiSend.mock.calls[0];
        expect(path).toBe("/receiving/reports/1/units");
        expect(method).toBe("PUT");
        expect(body.units).toEqual([
          { id: 101, serialNumber: "SN-1", assetTag: "LAP-013" },
          { id: 102, serialNumber: "SN-2", assetTag: "" },
          { id: 103, serialNumber: "", assetTag: "" },
        ]);
      });
    
      it("receives into inventory after a confirmation and reports the new tags", async () => {
        apiSend.mockResolvedValue({ success: true, createdAssets: ["LAP-013", "LAP-014"], purchaseRequestDelivered: true });
        setup("IT Manager", "/receiving?rr=1");
        await waitFor(() => screen.getByRole("button", { name: "Receive into inventory" }));
        fireEvent.click(screen.getByRole("button", { name: "Receive into inventory" }));
        expect(window.confirm).toHaveBeenCalled();
        await waitFor(() => screen.getByText(/Added to inventory: LAP-013, LAP-014/));
        expect(screen.getByText(/PR-2026-00005 is now Delivered/)).toBeTruthy();
        expect(apiSend.mock.calls[0][0]).toBe("/receiving/reports/1/receive");
      });
    
      it("does nothing when the confirmation is declined", async () => {
        window.confirm = vi.fn(() => false);
        setup("IT Manager", "/receiving?rr=1");
        await waitFor(() => screen.getByRole("button", { name: "Receive into inventory" }));
        fireEvent.click(screen.getByRole("button", { name: "Receive into inventory" }));
        expect(apiSend).not.toHaveBeenCalled();
      });
    
      it("signs with the saved signature without sending an image", async () => {
        apiGet.mockImplementation(async (url) => {
          if (url.startsWith("/receiving/reports?")) return LIST;
          if (url.startsWith("/receiving/reports/")) return { success: true, data: current };
          if (url === "/receiving/signature") return { success: true, data: { hasSignature: true, image: PNG } };
          return [];
        });
        apiSend.mockResolvedValue({ success: true });
        setup("IT Support", "/receiving?rr=1");
        await waitFor(() => screen.getByRole("button", { name: "Sign" }));
        fireEvent.click(screen.getByRole("button", { name: "Sign" }));
        await waitFor(() => screen.getByAltText("Your saved signature"));
        fireEvent.click(screen.getAllByRole("button", { name: "Sign" }).pop());
        await waitFor(() => expect(apiSend).toHaveBeenCalled());
        expect(apiSend.mock.calls[0]).toEqual(["/receiving/reports/1/sign", "POST", { role: "Checked by" }]);
      });
    });
    
    describe("print", () => {
      it("prints the report with serials, tags, the total and the signature picture", async () => {
        let html = "";
        window.open = vi.fn(() => ({ document: { write: (h) => (html += h), close: vi.fn() }, focus: vi.fn(), print: vi.fn() }));
        setup("IT Support", "/receiving?rr=1");
        await waitFor(() => screen.getByRole("button", { name: "Print" }));
        fireEvent.click(screen.getByRole("button", { name: "Print" }));
        expect(html).toContain('<meta charset="utf-8">'); // keeps the peso sign readable when printed
        expect(html).toContain("RECEIVING REPORT");
        expect(html).toContain("RR-2026-00001");
        expect(html).toContain("SN-1 (LAP-013)");
        expect(html).toContain("₱81,500.00");
        expect(html).toContain("For Finance");
        expect(html).toContain(`<img src="${PNG}"`);
        expect(html).toContain("APPROVED BY:");
      });
    
      it("follows the paper form: header fields, five columns, blank lines, total and signatures", async () => {
        let html = "";
        window.open = vi.fn(() => ({ document: { write: (h) => (html += h), close: vi.fn() }, focus: vi.fn(), print: vi.fn() }));
        setup("IT Support", "/receiving?rr=1");
        await waitFor(() => screen.getByRole("button", { name: "Print" }));
        fireEvent.click(screen.getByRole("button", { name: "Print" }));
        for (const label of ["SUPPLIER:", "COMPANY:", "CONTROL NO.:", "DATE:", "QUANTITY", "UNIT", "DESCRIPTION", "UNIT PRICE", "AMOUNT", "TOTAL", "RECEIVED BY:", "CHECKED BY:"]) {
          expect(html).toContain(label);
        }
        expect(html).toContain("<strong>DATE:</strong> 11/10/26"); // month/day/year like the paper form
        expect(html).toContain("size:landscape");
        expect(html.match(/<tr class="blank">/g)).toHaveLength(10); // 2 items + 10 blanks = 12 lines
        // the signature sits under RECEIVED BY, the unsigned ones stay empty
        expect(html.indexOf("RECEIVED BY:")).toBeLessThan(html.indexOf(PNG));
        expect(html.indexOf(PNG)).toBeLessThan(html.indexOf("CHECKED BY:"));
      });
    
      it("adds no blank lines beyond the form when there are many items", async () => {
        let html = "";
        window.open = vi.fn(() => ({ document: { write: (h) => (html += h), close: vi.fn() }, focus: vi.fn(), print: vi.fn() }));
        const base = detail().items[0];
        current = detail({ items: Array.from({ length: 14 }, (_, n) => ({ ...base, id: 200 + n, description: `Item ${n}`, units: [] })) });
        setup("IT Support", "/receiving?rr=1");
        await waitFor(() => screen.getByRole("button", { name: "Print" }));
        fireEvent.click(screen.getByRole("button", { name: "Print" }));
        expect(html.match(/<tr class="blank">/g)).toBeNull();
        expect(html).toContain("Item 13");
      });
    
      it("escapes text that could break the page", async () => {
        let html = "";
        window.open = vi.fn(() => ({ document: { write: (h) => (html += h), close: vi.fn() }, focus: vi.fn(), print: vi.fn() }));
        current = detail({ supplier: "<script>alert(1)</script>" });
        setup("IT Support", "/receiving?rr=1");
        await waitFor(() => screen.getByRole("button", { name: "Print" }));
        fireEvent.click(screen.getByRole("button", { name: "Print" }));
        expect(html).not.toContain("<script>alert(1)</script>");
        expect(html).toContain("&lt;script&gt;");
      });
    });
    
    describe("new report", () => {
      it("sends the items, the ordering department and the linked purchase request", async () => {
        apiSend.mockResolvedValue({ success: true, data: { id: 1 } });
        setup("IT Support");
        await waitFor(() => screen.getByText("RR-2026-00001"));
        fireEvent.click(screen.getByRole("button", { name: "+ New Receiving Report" }));
        await waitFor(() => screen.getByLabelText("Description 1"));
    
        fireEvent.change(screen.getByPlaceholderText("Supplier"), { target: { value: "ETI" } });
        fireEvent.change(screen.getByLabelText("Description 1"), { target: { value: "Wireless mouse" } });
        fireEvent.change(screen.getByLabelText("Type 1"), { target: { value: "Accessory" } });
        fireEvent.change(screen.getByLabelText("Category 1"), { target: { value: "Mouse" } });
        fireEvent.change(screen.getByLabelText("Brand 1"), { target: { value: "Logitech" } });
        fireEvent.change(screen.getByLabelText("Model 1"), { target: { value: "M185" } });
        fireEvent.change(screen.getByLabelText("Qty 1"), { target: { value: "3" } });
        fireEvent.change(screen.getByLabelText("Unit price 1"), { target: { value: "450" } });
        fireEvent.change(screen.getByLabelText("Department 1"), { target: { value: "Finance" } });
        fireEvent.change(screen.getByLabelText("Purchase request"), { target: { value: "5" } });
        fireEvent.click(screen.getByRole("button", { name: "Save Report" }));
    
        await waitFor(() => expect(apiSend).toHaveBeenCalled());
        const [path, method, body] = apiSend.mock.calls[0];
        expect([path, method]).toEqual(["/receiving/reports", "POST"]);
        expect(body).toMatchObject({ supplier: "ETI", receivedBy: "Ivy Support", prId: 5 });
        expect(body.items[0]).toMatchObject({ description: "Wireless mouse", assetType: "Accessory", category: "Mouse", qty: 3, unitPrice: "450", department: "Finance", tracked: true });
      });
    
      it("refuses to save without a supplier or an item description", async () => {
        setup("IT Support");
        await waitFor(() => screen.getByText("RR-2026-00001"));
        fireEvent.click(screen.getByRole("button", { name: "+ New Receiving Report" }));
        await waitFor(() => screen.getByRole("button", { name: "Save Report" }));
        fireEvent.click(screen.getByRole("button", { name: "Save Report" }));
        expect(screen.getByText(/Supplier and Received by are required/)).toBeTruthy();
        expect(apiSend).not.toHaveBeenCalled();
      });
    });
    
    describe("signature upload", () => {
      const openUpload = async () => {
        setup("IT Support", "/receiving?rr=1");
        await waitFor(() => screen.getByRole("button", { name: "Sign" }));
        fireEvent.click(screen.getByRole("button", { name: "Sign" })); // Checked by
        fireEvent.click(screen.getByRole("button", { name: "Upload a picture" }));
        return screen.getByLabelText("Signature picture");
      };
      const choose = (input) => fireEvent.change(input, { target: { files: [new File(["x"], "sig.jpg", { type: "image/jpeg" })] } });
      const confirm = () => screen.getAllByRole("button", { name: /^Sign(ing…)?$/ }).pop();
    
      beforeEach(() => { picture.impl = () => new Promise(() => {}); });
    
      it("shows that it is reading the picture, then the preview, then signs with it", async () => {
        let finish;
        picture.impl = () => new Promise((r) => { finish = r; });
        apiSend.mockResolvedValue({ success: true });
        const input = await openUpload();
        choose(input);
        await waitFor(() => screen.getByRole("status"));
        expect(screen.getByRole("status").textContent).toMatch(/Reading the picture/);
        expect(input.disabled).toBe(true);
        expect(confirm().disabled).toBe(true); // cannot sign with nothing yet
    
        finish("data:image/png;base64,SMALL");
        await waitFor(() => screen.getByAltText("Signature preview"));
        expect(screen.queryByRole("status")).toBeNull();
    
        fireEvent.click(confirm());
        await waitFor(() => expect(apiSend).toHaveBeenCalled());
        expect(apiSend.mock.calls[0]).toEqual(["/receiving/reports/1/sign", "POST", { role: "Checked by", image: "data:image/png;base64,SMALL", save: false }]);
        await waitFor(() => screen.getByText("Signed as Checked by."));
      });
    
      it("shows a problem with the picture inside the signing panel, not at the top of the page", async () => {
        picture.impl = async () => { throw new Error("No signature was found in the picture. Use dark ink on white paper."); };
        const input = await openUpload();
        choose(input);
        await waitFor(() => screen.getByText(/No signature was found/));
        expect(screen.getByText(/No signature was found/).closest("div").className).toBe("state-error");
        expect(apiSend).not.toHaveBeenCalled();
        expect(screen.queryByAltText("Signature preview")).toBeNull();
        expect(input.disabled).toBe(false); // free to choose another picture
      });
    
      it("explains a refused upload (413 or a dropped connection) and lets you try again", async () => {
        picture.impl = async () => "data:image/png;base64,SMALL";
        apiSend.mockRejectedValueOnce(new Error("POST /receiving/reports/1/sign failed (413)"));
        const input = await openUpload();
        choose(input);
        await waitFor(() => screen.getByAltText("Signature preview"));
        fireEvent.click(confirm());
        await waitFor(() => screen.getByText(/limit: "1mb"/));
        expect(confirm().disabled).toBe(false);
    
        apiSend.mockRejectedValueOnce(new Error("Failed to fetch"));
        fireEvent.click(confirm());
        await waitFor(() => expect(apiSend).toHaveBeenCalledTimes(2));
        await waitFor(() => screen.getByText(/limit: "1mb"/));
      });
    
      it("sends once even if Sign is pressed twice while it is working", async () => {
        picture.impl = async () => "data:image/png;base64,SMALL";
        apiSend.mockReturnValue(new Promise(() => {})); // the server is slow
        const input = await openUpload();
        choose(input);
        await waitFor(() => screen.getByAltText("Signature preview"));
        fireEvent.click(confirm());
        await waitFor(() => screen.getByRole("status"));
        expect(screen.getByRole("status").textContent).toMatch(/Signing/);
        fireEvent.click(confirm());
        fireEvent.click(confirm());
        expect(apiSend).toHaveBeenCalledTimes(1);
      });
    
      it("asks for a signature first when none was chosen", async () => {
        await openUpload();
        fireEvent.click(confirm());
        // the confirm button is disabled only while busy; with no picture it explains instead of sending
        expect(screen.getByText("Draw or choose your signature first.")).toBeTruthy();
        expect(apiSend).not.toHaveBeenCalled();
      });
    });
    pload();
    fireEvent.click(confirm());
    // the confirm button is disabled only while busy; with no picture it explains instead of sending
    expect(screen.getByText("Draw or choose your signature first.")).toBeTruthy();
    expect(apiSend).not.toHaveBeenCalled();
  });
});
