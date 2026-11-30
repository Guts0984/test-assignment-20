import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authorship, createVersion, diffVersions, listVersions, restoreVersion } from '../api/version-api';

export const versionKeys = { list: (id: string) => ['versions', id] as const };

export const useVersions = (id: string) => useQuery({ queryKey: versionKeys.list(id), queryFn: () => listVersions(id) });
export const useDiff = (id: string, from: string | undefined, to: string | undefined) =>
  useQuery({ queryKey: ['diff', id, from, to], queryFn: () => diffVersions(id, from ?? '', to ?? ''), enabled: !!from && !!to });
export const useAuthorship = (id: string, version?: string) => useQuery({ queryKey: ['authorship', id, version ?? 'current'], queryFn: () => authorship(id, version), refetchInterval: version ? false : 8000 });

export const useCreateVersion = (id: string) => {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (label?: string) => createVersion(id, label), onSuccess: () => qc.invalidateQueries({ queryKey: versionKeys.list(id) }) });
};
export const useRestoreVersion = (id: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (versionId: string) => restoreVersion(id, versionId),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: versionKeys.list(id) }), qc.invalidateQueries({ queryKey: ['threads', id] }), qc.invalidateQueries({ queryKey: ['authorship', id] })]),
  });
};
