import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { ComponentCatalog } from "@/components/component-catalog";

it("lets the user filter and open a known MPN", async () => {
  const select = vi.fn();
  render(<ComponentCatalog onSelect={select} />);

  const part = await screen.findByRole("button", { name: /LM2596S-ADJ/ });
  fireEvent.click(part);
  expect(select).toHaveBeenCalledWith("LM2596S-ADJ");

  fireEvent.change(screen.getByLabelText("Lọc theo mã hoặc tên"), { target: { value: "ic ha ap" } });
  expect(screen.getByRole("button", { name: /LM2596S-ADJ/ })).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText("Nhóm linh kiện"), { target: { value: "passive" } });
  expect(await screen.findByText("Node 5 chưa nhận dữ liệu linh kiện.")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Nhóm linh kiện"), { target: { value: "ics" } });
  await screen.findByRole("button", { name: /LM2596S-ADJ/ });

  fireEvent.change(screen.getByLabelText("Khu vực"), { target: { value: "JP" } });
  expect(await screen.findByText("Node 5 chưa nhận dữ liệu linh kiện.")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Khu vực"), { target: { value: "VN" } });
  await screen.findByRole("button", { name: /LM2596S-ADJ/ });

  fireEvent.change(screen.getByLabelText("Lọc theo mã hoặc tên"), { target: { value: "missing" } });
  expect(screen.getByText("Không tìm thấy mã phù hợp.")).toBeInTheDocument();
});
