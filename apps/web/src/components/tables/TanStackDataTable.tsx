import {
  createPaginatedRowModel,
  createSortedRowModel,
  flexRender,
  rowPaginationFeature,
  rowSortingFeature,
  tableFeatures,
  useTable,
  type ColumnDef,
} from '@tanstack/react-table';

const dataTableFeatures = tableFeatures({
  rowSortingFeature,
  rowPaginationFeature,
  sortedRowModel: createSortedRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
});

export type TanStackDataTableColumn<TData = any> = ColumnDef<any, any, any>;

type TanStackDataTableProps<TData> = {
  columns: TanStackDataTableColumn<TData>[];
  data: TData[];
  pageSize?: number;
};

export function TanStackDataTable<TData>({ columns, data, pageSize = 10 }: TanStackDataTableProps<TData>) {
  const table = useTable({
    features: dataTableFeatures,
    columns,
    data,
    initialState: {
      pagination: {
        pageIndex: 0,
        pageSize,
      },
    },
  } as any);

  const pageIndex = table.state.pagination?.pageIndex ?? 0;
  const currentPageSize = table.state.pagination?.pageSize ?? pageSize;
  const pageCount = table.getPageCount();
  const canPrevious = table.getCanPreviousPage();
  const canNext = table.getCanNextPage();

  return (
    <div className="table-wrap schema-table-demo-table">
      <table>
        <thead>
          {table.getHeaderGroups().map((headerGroup) => (
            <tr key={headerGroup.id}>
              {headerGroup.headers.map((header) => {
                const sortDirection = header.column.getIsSorted?.();
                return (
                  <th key={header.id}>
                    <button
                      className="table-sort-button"
                      type="button"
                      onClick={header.column.getToggleSortingHandler?.()}
                      aria-label={`排序 ${String(header.column.columnDef.header ?? header.id)}`}
                    >
                      <span>{header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}</span>
                      <span aria-hidden="true">
                        {sortDirection === 'asc' ? ' ↑' : sortDirection === 'desc' ? ' ↓' : ' ⇅'}
                      </span>
                    </button>
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {table.getRowModel().rows.map((row) => (
            <tr key={row.id}>
              {row.getAllCells().map((cell) => (
                <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      {table.getRowModel().rows.length === 0 ? <div className="empty-state">暂无数据</div> : null}

      <div className="table-pagination">
        <span>
          第 {pageIndex + 1} / {Number.isFinite(pageCount) ? pageCount : 0} 页
        </span>
        <button type="button" disabled={!canPrevious} onClick={() => table.previousPage()}>
          上一页
        </button>
        <button type="button" disabled={!canNext} onClick={() => table.nextPage()}>
          下一页
        </button>
        <label>
          每页
          <select
            className="ui-select table-page-size-select"
            value={currentPageSize}
            onChange={(event) => {
              table.setPageSize(Number(event.target.value));
            }}
          >
            {[5, 10, 20, 50].map((size) => (
              <option key={size} value={size}>
                {size} 条
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}

export { dataTableFeatures };

