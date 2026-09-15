import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { z } from 'zod';
import { SchemaForm } from './SchemaForm';

const demoUserSchema = z.object({
  name: z.string().min(2, '姓名至少2个字符'),
  age: z.coerce.number().min(18, '年龄需满18岁'),
});

describe('SchemaForm', () => {
  it('calls onSubmit with safe-parsed values when validation passes', async () => {
    const onSubmit = vi.fn();
    render(
      <SchemaForm schema={demoUserSchema} onSubmit={onSubmit}>
        {({ register, errors }) => (
          <div>
            <label>
              姓名
              <input data-testid="name" {...register('name')} />
            </label>
            {errors.name && <span role="alert">{String(errors.name.message)}</span>}
            <label>
              年龄
              <input data-testid="age" {...register('age')} />
            </label>
            {errors.age && <span role="alert">{String(errors.age.message)}</span>}
            <button type="submit">提交</button>
          </div>
        )}
      </SchemaForm>,
    );

    fireEvent.change(screen.getByTestId('name'), { target: { value: 'Ada' } });
    fireEvent.change(screen.getByTestId('age'), { target: { value: '36' } });
    fireEvent.click(screen.getByRole('button', { name: '提交' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({ name: 'Ada', age: 36 });
    });
  });

  it('shows manual validation errors when schema parsing fails', async () => {
    const onSubmit = vi.fn();
    render(
      <SchemaForm schema={demoUserSchema} onSubmit={onSubmit}>
        {({ register, errors }) => (
          <div>
            <label>
              姓名
              <input data-testid="name" {...register('name')} />
            </label>
            {errors.name && <span role="alert">{String(errors.name.message)}</span>}
            <label>
              年龄
              <input data-testid="age" {...register('age')} />
            </label>
            {errors.age && <span role="alert">{String(errors.age.message)}</span>}
            <button type="submit">提交</button>
          </div>
        )}
      </SchemaForm>,
    );

    fireEvent.change(screen.getByTestId('age'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: '提交' }));

    expect(await screen.findByText('姓名至少2个字符')).toBeInTheDocument();
    expect(await screen.findByText('年龄需满18岁')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
