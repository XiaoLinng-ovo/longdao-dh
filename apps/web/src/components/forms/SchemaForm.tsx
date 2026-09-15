import type { ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';

type FormValues = Record<string, unknown>;
type Register = ReturnType<typeof useForm<FormValues>>['register'];
type FormErrors = ReturnType<typeof useForm<FormValues>>['formState']['errors'];

type SchemaFormProps<TSchema extends z.ZodType> = {
  schema: TSchema;
  onSubmit: (values: z.infer<TSchema>) => void | Promise<void>;
  children: (form: { register: Register; errors: FormErrors }) => ReactNode;
};

function zodResolver<TSchema extends z.ZodType>(schema: TSchema) {
  return (values: unknown) => {
    const result = schema.safeParse(values);

    if (result.success) {
      return {
        values: result.data as z.infer<TSchema> & Record<string, unknown>,
        errors: {},
      };
    }

    const errors = Object.fromEntries(
      result.error.issues.map((issue) => {
        const path = issue.path.join('.') || 'root';
        return [
          path,
          {
            type: 'manual',
            message: issue.message,
          },
        ];
      }),
    );

    return {
      values: {},
      errors,
    };
  };
}

export function SchemaForm<TSchema extends z.ZodType>({ schema, onSubmit, children }: SchemaFormProps<TSchema>) {
  const form = useForm<FormValues>({
    resolver: zodResolver(schema) as never,
  });

  return (
    <form onSubmit={form.handleSubmit((values) => onSubmit(values as z.infer<TSchema>))} noValidate>
      {children({
        register: form.register,
        errors: form.formState.errors,
      })}
    </form>
  );
}

