import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "./client";
import type { components } from "./schema";

export type BulkSettings = {
  role?: components["schemas"]["UserRole"];
  hall_ids?: string[];
  is_active?: boolean;
  default_meal_type_id?: string;
  meals?: Partial<Record<components["schemas"]["MealKind"], boolean>>;
};

export type BulkResult = {
  applied: boolean;
  changed_ids: string[];
  issues: { user_id: string | null; code: string }[];
};

export function useBulkUserSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ userIds, settings, apply }: {
      userIds: string[];
      settings: BulkSettings;
      apply: boolean;
    }) => apiFetch<BulkResult>("/admin/users/bulk-settings", {
      method: apply ? "PUT" : "POST",
      body: JSON.stringify({ user_ids: userIds, settings }),
    }),
    onSuccess: async (result) => {
      if (result.applied) {
        await Promise.all([
          ["op", "users"], ["people"], ["defaults"], ["calendar"], ["report"],
        ].map((queryKey) => client.invalidateQueries({ queryKey })));
      }
    },
  });
}
