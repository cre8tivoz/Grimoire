import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { VaultTree } from "../features/vault/VaultTree";
import type { VaultTreeResponse } from "../app/vault";

// Mock lucide-react to avoid SVG rendering issues in jsdom
vi.mock("lucide-react", () => ({
  ChevronDown: (props: any) => <span data-testid="chevron-down" {...props} />,
  ChevronRight: (props: any) => <span data-testid="chevron-right" {...props} />,
  Archive: (props: any) => <span data-testid="archive" {...props} />,
  Trash2: (props: any) => <span data-testid="trash" {...props} />,
}));

const emptyTree: VaultTreeResponse = { wings: [], itemCount: 0 };
const emptyWithWings: VaultTreeResponse = {
  itemCount: 0,
  wings: [
    {
      id: "w1", name: "Act One", description: null,
      halls: [{
        id: "h1", name: "Characters", description: null,
        rooms: [{
          id: "r1", name: "Protagonists", description: null,
          drawers: [{
            id: "d1", name: "Main Cast", description: null,
            items: [],
          }],
        }],
      }],
    },
  ],
};

const treeWithItems: VaultTreeResponse = {
  itemCount: 2,
  wings: [
    {
      id: "w1", name: "Act One", description: null,
      halls: [{
        id: "h1", name: "Characters", description: null,
        rooms: [{
          id: "r1", name: "Protagonists", description: null,
          drawers: [{
            id: "d1", name: "Main Cast", description: null,
            items: [
              { id: "i1", title: "Alice", itemType: "character", content: null, wordCount: 0, path: "Alice" },
              { id: "i2", title: "Bob", itemType: "character", content: null, wordCount: 0, path: "Bob" },
            ],
          }],
        }],
      }],
    },
  ],
};

const noop = () => {};

function renderTree(activeItemId = "", expandedNodeIds = new Set<string>()) {
  return render(
    <VaultTree
      tree={treeWithItems}
      activeItemId={activeItemId}
      expandedNodeIds={expandedNodeIds}
      onArchiveItem={noop}
      onDeleteItem={noop}
      onCreateNode={noop}
      onToggle={noop}
      onSelectItem={noop}
    />,
  );
}

describe("VaultTree", () => {
  it("shows empty state when no wings and no items", () => {
    render(<VaultTree tree={emptyTree} activeItemId="" expandedNodeIds={new Set()} onArchiveItem={noop} onDeleteItem={noop} onCreateNode={noop} onToggle={noop} onSelectItem={noop} />);
    expect(screen.getByText("The Vault is quiet")).toBeInTheDocument();
  });

  it("shows tree when wings exist but itemCount is zero", () => {
    render(<VaultTree tree={emptyWithWings} activeItemId="" expandedNodeIds={new Set()} onArchiveItem={noop} onDeleteItem={noop} onCreateNode={noop} onToggle={noop} onSelectItem={noop} />);
    expect(screen.queryByText("The Vault is quiet")).not.toBeInTheDocument();
    expect(screen.getByText("Act One")).toBeInTheDocument();
  });

  it("renders wing names", () => {
    renderTree("", new Set(["w1", "h1", "r1", "d1"]));
    expect(screen.getByText("Act One")).toBeInTheDocument();
    expect(screen.getByText("Characters")).toBeInTheDocument();
    expect(screen.getByText("Protagonists")).toBeInTheDocument();
    expect(screen.getByText("Main Cast")).toBeInTheDocument();
  });

  it("renders item titles", () => {
    renderTree("", new Set(["w1", "h1", "r1", "d1"]));
    expect(screen.getByText("Alice")).toBeInTheDocument();
    expect(screen.getByText("Bob")).toBeInTheDocument();
  });

  it("calls onSelectItem when item is clicked", async () => {
    const user = userEvent.setup();
    const onSelectItem = vi.fn();
    render(<VaultTree tree={treeWithItems} activeItemId="" expandedNodeIds={new Set(["w1", "h1", "r1", "d1"])} onArchiveItem={noop} onDeleteItem={noop} onCreateNode={noop} onToggle={noop} onSelectItem={onSelectItem} />);
    await user.click(screen.getByText("Alice"));
    expect(onSelectItem).toHaveBeenCalledWith("i1");
  });

  it("calls onToggle when branch is clicked", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    render(<VaultTree tree={treeWithItems} activeItemId="" expandedNodeIds={new Set()} onArchiveItem={noop} onDeleteItem={noop} onCreateNode={noop} onToggle={onToggle} onSelectItem={noop} />);
    await user.click(screen.getByText("Act One"));
    expect(onToggle).toHaveBeenCalledWith("w1");
  });

  it("shows archive button for items", () => {
    renderTree("", new Set(["w1", "h1", "r1", "d1"]));
    const archiveButtons = screen.getAllByLabelText("Archive Alice");
    expect(archiveButtons.length).toBeGreaterThan(0);
  });

  it("shows a delete button that calls onDeleteItem without selecting the item", async () => {
    const user = userEvent.setup();
    const onDeleteItem = vi.fn();
    const onSelectItem = vi.fn();
    render(<VaultTree tree={treeWithItems} activeItemId="" expandedNodeIds={new Set(["w1", "h1", "r1", "d1"])} onArchiveItem={noop} onDeleteItem={onDeleteItem} onCreateNode={noop} onToggle={noop} onSelectItem={onSelectItem} />);

    await user.click(screen.getByLabelText("Delete Alice"));

    expect(onDeleteItem).toHaveBeenCalledWith("i1");
    expect(onSelectItem).not.toHaveBeenCalled();
  });

  it("activates the delete button with the keyboard", async () => {
    const user = userEvent.setup();
    const onDeleteItem = vi.fn();
    render(<VaultTree tree={treeWithItems} activeItemId="" expandedNodeIds={new Set(["w1", "h1", "r1", "d1"])} onArchiveItem={noop} onDeleteItem={onDeleteItem} onCreateNode={noop} onToggle={noop} onSelectItem={noop} />);

    screen.getByLabelText("Delete Alice").focus();
    await user.keyboard("{Enter}");

    expect(onDeleteItem).toHaveBeenCalledWith("i1");
  });

  it("shows create buttons for branches with matching title tooltips", () => {
    render(<VaultTree tree={treeWithItems} activeItemId="" expandedNodeIds={new Set(["w1"])} onArchiveItem={noop} onDeleteItem={noop} onCreateNode={noop} onToggle={noop} onSelectItem={noop} />);
    const newHallBtn = screen.getByLabelText("New Hall in Act One");
    expect(newHallBtn).toBeInTheDocument();
    expect(newHallBtn).toHaveAttribute("title", "New Hall in Act One");
  });

  it("highlights active item and renders item title tooltip", () => {
    renderTree("i1", new Set(["w1", "h1", "r1", "d1"]));
    const alice = screen.getByText("Alice").closest("[class*='tree-item']");
    expect(alice).toHaveClass("active");
    expect(alice).toHaveAttribute("title", "Alice");
  });
});
