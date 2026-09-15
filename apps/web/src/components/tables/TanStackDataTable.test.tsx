import { describe, expect, it } from 'vitest';
import { createColumnHelper } from '@tanstack/react-table';
import { fireEvent, render, screen } from '@testing-library/react';
import { dataTableFeatures, TanStackDataTable } from './TanStackDataTable';

type DemoRow = {
  name: string;
  score: number;
};

const columnHelper = createColumnHelper<typeof dataTableFeatures, DemoRow>();

const columns = columnHelper.columns([
  columnHelper.accessor('name', {
    header: 'Name',
    cell: (info) => info.getValue(),
    sortDescFirst: false,
  }),
  columnHelper.accessor('score', {
    header: 'Score',
    cell: (info) => info.getValue(),
  }),
]);

const data: DemoRow[] = [
  { name: 'Charlie', score: 3 },
  { name: 'Alice', score: 2 },
  { name: 'Bob', score: 1 },
  { name: 'Eve', score: 5 },
  { name: 'David', score: 4 },
  { name: 'Frank', score: 6 },
];

function bodyRowTexts() {
  return screen.getAllByRole('row').slice(1).map((row) => row.textContent);
}

describe('TanStackDataTable', () => {
  it('renders client pagination and navigates pages', () => {
    render(<TanStackDataTable columns={columns} data={data} pageSize={3} />);

    expect(screen.getByText('第 1 / 2 页')).toBeInTheDocument();
    expect(bodyRowTexts()[0]).toContain('Charlie');

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));

    expect(screen.getByText('第 2 / 2 页')).toBeInTheDocument();
    expect(bodyRowTexts()[0]).toContain('Eve');

    fireEvent.click(screen.getByRole('button', { name: '上一页' }));
    expect(bodyRowTexts()[0]).toContain('Charlie');
  });

  it('sorts rows when a sortable header is clicked', () => {
    render(<TanStackDataTable columns={columns} data={data} pageSize={3} />);

    fireEvent.click(screen.getByRole('button', { name: '排序 Name' }));

    expect(bodyRowTexts()[0]).toContain('Alice');
    expect(bodyRowTexts()[1]).toContain('Bob');
    expect(bodyRowTexts()[2]).toContain('Charlie');
  });
});
