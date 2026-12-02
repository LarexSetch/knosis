import { useCallback, useEffect, useRef, useState } from 'react';
import { importService } from '../../api/importService';
import { knowledgeService } from '../../api/knowledgeService';
import { ontologyService } from '../../api/ontologyService';
import type { CreateKnowledgeImportRequest } from '../../../../backend/src/knowlage/import/dto/request.dto';
import CreateImportDialog from './components/CreateImportDialog';
import CreateKnowledgeDialog from './components/CreateKnowledgeDialog';
import ImportDetails from './components/ImportDetails';
import ImportResult from './components/ImportResult';
import ImportsSidebar from './components/ImportsSidebar';
import { normalizeImportStatus } from './status';
import type {
  ImportDetailsData,
  ImportListItem,
  KnowledgeListItem,
  OntologyOption,
} from './types';

function formatErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export default function ImportPage() {
  const [knowledgeItems, setKnowledgeItems] = useState<KnowledgeListItem[]>([]);
  const [ontologies, setOntologies] = useState<OntologyOption[]>([]);
  const [selectedKnowledgeId, setSelectedKnowledgeId] = useState<string | null>(null);
  const [expandedKnowledgeIds, setExpandedKnowledgeIds] = useState<Record<string, boolean>>({});
  const [importsByKnowledge, setImportsByKnowledge] = useState<Record<string, ImportListItem[]>>({});
  const [loadingKnowledgeIds, setLoadingKnowledgeIds] = useState<Record<string, boolean>>({});
  const [selectedImportId, setSelectedImportId] = useState<string | null>(null);
  const [importDetailsById, setImportDetailsById] = useState<Record<string, ImportDetailsData>>({});
  const [isLoadingKnowledge, setIsLoadingKnowledge] = useState(true);
  const [isLoadingDetails, setIsLoadingDetails] = useState(false);
  const [isCreateKnowledgeOpen, setIsCreateKnowledgeOpen] = useState(false);
  const [createImportKnowledgeId, setCreateImportKnowledgeId] = useState<string | null>(null);
  const [isSubmittingKnowledge, setIsSubmittingKnowledge] = useState(false);
  const [isSubmittingImport, setIsSubmittingImport] = useState(false);
  const [isApprovingImport, setIsApprovingImport] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const importsByKnowledgeRef = useRef(importsByKnowledge);
  importsByKnowledgeRef.current = importsByKnowledge;
  const importDetailsRef = useRef(importDetailsById);
  importDetailsRef.current = importDetailsById;
  const pendingKnowledgeLoadsRef = useRef<Set<string>>(new Set());
  const pendingImportLoadsRef = useRef<Set<string>>(new Set());
  const isMountedRef = useRef(true);

  const selectedImport = selectedImportId ? importDetailsById[selectedImportId] : undefined;

  const loadImportsForKnowledge = useCallback(async (knowledgeId: string) => {
    if (
      importsByKnowledgeRef.current[knowledgeId] !== undefined
      || pendingKnowledgeLoadsRef.current.has(knowledgeId)
    ) {
      return;
    }

    pendingKnowledgeLoadsRef.current.add(knowledgeId);
    setLoadingKnowledgeIds((current) => ({ ...current, [knowledgeId]: true }));

    try {
      const response = await importService.findAll(knowledgeId);
      if (!isMountedRef.current) {
        return;
      }

      setImportsByKnowledge((current) => ({ ...current, [knowledgeId]: response.items }));
      setErrorMessage(null);
    } catch (error) {
      if (isMountedRef.current) {
        setErrorMessage(formatErrorMessage(error, 'Не удалось загрузить список импортов'));
      }
    } finally {
      pendingKnowledgeLoadsRef.current.delete(knowledgeId);
      if (isMountedRef.current) {
        setLoadingKnowledgeIds((current) => ({ ...current, [knowledgeId]: false }));
      }
    }
  }, []);

  const loadImportDetails = useCallback(async (knowledgeId: string, importId: string) => {
    if (
      importDetailsRef.current[importId]
      || pendingImportLoadsRef.current.has(importId)
    ) {
      return;
    }

    pendingImportLoadsRef.current.add(importId);
    setIsLoadingDetails(true);

    try {
      const details = await importService.findById(knowledgeId, importId);
      if (!isMountedRef.current) {
        return;
      }

      setImportDetailsById((current) => ({ ...current, [importId]: details }));
      setErrorMessage(null);
    } catch (error) {
      if (isMountedRef.current) {
        setErrorMessage(formatErrorMessage(error, 'Не удалось загрузить содержимое импорта'));
      }
    } finally {
      pendingImportLoadsRef.current.delete(importId);
      if (isMountedRef.current) {
        setIsLoadingDetails(pendingImportLoadsRef.current.size > 0);
      }
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;

    async function loadInitialData() {
      setIsLoadingKnowledge(true);

      try {
        const [knowledgeResponse, ontologyResponse] = await Promise.all([
          knowledgeService.findAll(),
          ontologyService.findAll(),
        ]);

        if (!isMountedRef.current) {
          return;
        }

        setKnowledgeItems(knowledgeResponse.items);
        setOntologies(ontologyResponse.items);

        const firstKnowledge = knowledgeResponse.items[0];
        if (firstKnowledge) {
          setSelectedKnowledgeId(firstKnowledge.id);
          setExpandedKnowledgeIds({ [firstKnowledge.id]: true });
          void loadImportsForKnowledge(firstKnowledge.id);
        }
        setErrorMessage(null);
      } catch (error) {
        if (isMountedRef.current) {
          setErrorMessage(formatErrorMessage(error, 'Не удалось загрузить базы знаний'));
        }
      } finally {
        if (isMountedRef.current) {
          setIsLoadingKnowledge(false);
        }
      }
    }

    void loadInitialData();

    return () => {
      isMountedRef.current = false;
    };
  }, [loadImportsForKnowledge]);

  function handleSelectKnowledge(knowledgeId: string) {
    setSelectedKnowledgeId(knowledgeId);
    setExpandedKnowledgeIds((current) => ({ ...current, [knowledgeId]: true }));
    if (selectedKnowledgeId !== knowledgeId) {
      setSelectedImportId(null);
    }
    void loadImportsForKnowledge(knowledgeId);
  }

  function handleToggleKnowledge(knowledgeId: string, open: boolean) {
    setExpandedKnowledgeIds((current) => ({ ...current, [knowledgeId]: open }));
    if (open) {
      void loadImportsForKnowledge(knowledgeId);
    }
  }

  function handleSelectImport(knowledgeId: string, importId: string) {
    setSelectedKnowledgeId(knowledgeId);
    setSelectedImportId(importId);
    void loadImportDetails(knowledgeId, importId);
  }

  async function handleCreateKnowledge(payload: { name: string; summary: string }) {
    setIsSubmittingKnowledge(true);
    try {
      const created = await knowledgeService.create({
        name: payload.name,
        summary: payload.summary,
        nodes: [],
        relations: [],
        contexts: [],
        contextRelations: [],
      });

      if (!isMountedRef.current) {
        return;
      }

      setKnowledgeItems((current) => [created, ...current]);
      setImportsByKnowledge((current) => ({ ...current, [created.id]: [] }));
      setExpandedKnowledgeIds((current) => ({ ...current, [created.id]: true }));
      setSelectedKnowledgeId(created.id);
      setSelectedImportId(null);
      setIsCreateKnowledgeOpen(false);
      setErrorMessage(null);
    } catch (error) {
      if (isMountedRef.current) {
        setErrorMessage(formatErrorMessage(error, 'Не удалось создать базу знаний'));
      }
    } finally {
      if (isMountedRef.current) {
        setIsSubmittingKnowledge(false);
      }
    }
  }

  async function handleCreateImport(
    knowledgeId: string,
    request: CreateKnowledgeImportRequest,
  ) {
    setIsSubmittingImport(true);
    try {
      const created = await importService.create(knowledgeId, request);
      if (!isMountedRef.current) {
        return;
      }

      const summaryItem: ImportListItem = {
        id: created.id,
        name: created.name,
        status: created.status,
        progress: created.progress,
        resultSummary: created.resultSummary,
        errorMessage: created.errorMessage,
        ontology: created.ontology,
        knowledge: created.knowledge,
        createdAt: created.createdAt,
        updatedAt: created.updatedAt,
      };

      setImportsByKnowledge((current) => ({
        ...current,
        [knowledgeId]: [summaryItem, ...(current[knowledgeId] ?? [])],
      }));
      setImportDetailsById((current) => ({ ...current, [created.id]: created }));
      setExpandedKnowledgeIds((current) => ({ ...current, [knowledgeId]: true }));
      setSelectedKnowledgeId(knowledgeId);
      setSelectedImportId(created.id);
      setCreateImportKnowledgeId(null);
      setErrorMessage(null);
    } catch (error) {
      if (isMountedRef.current) {
        setErrorMessage(formatErrorMessage(error, 'Не удалось создать импорт'));
      }
    } finally {
      if (isMountedRef.current) {
        setIsSubmittingImport(false);
      }
    }
  }

  async function handleDeleteImport(knowledgeId: string, id: string) {
    try {
      await importService.delete(knowledgeId, id);
      if (!isMountedRef.current) {
        return;
      }

      const currentItems = importsByKnowledgeRef.current[knowledgeId] ?? [];
      const remaining = currentItems.filter((item) => item.id !== id);
      setImportsByKnowledge((current) => ({ ...current, [knowledgeId]: remaining }));
      setImportDetailsById((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });

      if (selectedImportId === id) {
        const nextId = remaining[0]?.id ?? null;
        setSelectedImportId(nextId);
        if (nextId) {
          void loadImportDetails(knowledgeId, nextId);
        }
      }
      setErrorMessage(null);
    } catch (error) {
      if (isMountedRef.current) {
        setErrorMessage(formatErrorMessage(error, 'Не удалось удалить импорт'));
      }
    }
  }

  const applyUpdatedImport = useCallback((updated: ImportDetailsData) => {
    const knowledgeId = updated.knowledge.id;
    const summaryItem: ImportListItem = {
      id: updated.id,
      name: updated.name,
      status: updated.status,
      progress: updated.progress,
      resultSummary: updated.resultSummary,
      errorMessage: updated.errorMessage,
      ontology: updated.ontology,
      knowledge: updated.knowledge,
      createdAt: updated.createdAt,
      updatedAt: updated.updatedAt,
    };

    setImportDetailsById((current) => ({ ...current, [updated.id]: updated }));
    setImportsByKnowledge((current) => ({
      ...current,
      [knowledgeId]: (current[knowledgeId] ?? []).map((item) =>
        item.id === updated.id ? summaryItem : item,
      ),
    }));
  }, []);

  useEffect(() => {
    if (!selectedImport || normalizeImportStatus(selectedImport.status) !== 'processing') {
      return;
    }

    const knowledgeId = selectedImport.knowledge.id;
    const importId = selectedImport.id;

    const timer = window.setInterval(() => {
      void importService
        .findById(knowledgeId, importId)
        .then((fresh) => {
          if (isMountedRef.current) {
            applyUpdatedImport(fresh);
          }
        })
        .catch(() => {
          // Ignore transient polling failures
        });
    }, 2000);

    return () => {
      window.clearInterval(timer);
    };
  }, [applyUpdatedImport, selectedImport]);

  async function handleStartImport(knowledgeId: string, id: string) {
    try {
      const updated = await importService.start(knowledgeId, id, { autoApprove: true });
      if (!isMountedRef.current) {
        return;
      }
      applyUpdatedImport(updated);
      setErrorMessage(null);
    } catch (error) {
      if (isMountedRef.current) {
        setErrorMessage(formatErrorMessage(error, 'Не удалось запустить импорт'));
      }
    }
  }

  async function handleResumeImport(knowledgeId: string, id: string) {
    try {
      const updated = await importService.resume(knowledgeId, id, { autoApprove: true });
      if (!isMountedRef.current) {
        return;
      }
      applyUpdatedImport(updated);
      setErrorMessage(null);
    } catch (error) {
      if (isMountedRef.current) {
        setErrorMessage(formatErrorMessage(error, 'Не удалось продолжить импорт'));
      }
    }
  }

  async function handleApproveImport(knowledgeId: string, id: string) {
    setIsApprovingImport(true);
    try {
      const updated = await importService.approve(knowledgeId, id);
      if (!isMountedRef.current) {
        return;
      }
      applyUpdatedImport(updated);
      setErrorMessage(null);
    } catch (error) {
      if (isMountedRef.current) {
        setErrorMessage(formatErrorMessage(error, 'Не удалось применить Diff-патч'));
      }
    } finally {
      if (isMountedRef.current) {
        setIsApprovingImport(false);
      }
    }
  }

  return (
    <div className="flex h-[calc(100vh-40px)] min-h-[360px] min-w-0 flex-col">
      {errorMessage && (
        <div
          className="flex items-center justify-between border-b border-red-900 bg-red-950/60 px-3 py-1.5 text-xs text-red-200"
          role="alert"
        >
          <span>{errorMessage}</span>
          <button
            className="rounded px-2 py-0.5 text-red-200 hover:bg-red-900/60"
            onClick={() => setErrorMessage(null)}
            type="button"
          >
            Скрыть
          </button>
        </div>
      )}

      <div className="flex min-h-0 min-w-0 flex-1 overflow-x-auto">
        <ImportsSidebar
          expandedKnowledgeIds={expandedKnowledgeIds}
          importsByKnowledge={importsByKnowledge}
          isLoadingKnowledge={isLoadingKnowledge}
          knowledgeItems={knowledgeItems}
          loadingKnowledgeIds={loadingKnowledgeIds}
          onCreateImport={(knowledgeId) =>
            setCreateImportKnowledgeId(knowledgeId ?? selectedKnowledgeId ?? knowledgeItems[0]?.id ?? null)
          }
          onCreateKnowledge={() => setIsCreateKnowledgeOpen(true)}
          onSelectImport={handleSelectImport}
          onSelectKnowledge={handleSelectKnowledge}
          onToggleKnowledge={handleToggleKnowledge}
          selectedImportId={selectedImportId}
          selectedKnowledgeId={selectedKnowledgeId}
        />
        <ImportDetails
          hasKnowledge={knowledgeItems.length > 0}
          isLoading={isLoadingDetails}
          item={selectedImport}
          onCreateKnowledge={() => setIsCreateKnowledgeOpen(true)}
          onDelete={(knowledgeId, id) => void handleDeleteImport(knowledgeId, id)}
          onResume={(knowledgeId, id) => void handleResumeImport(knowledgeId, id)}
          onStart={(knowledgeId, id) => void handleStartImport(knowledgeId, id)}
        />
        <ImportResult
          isApproving={isApprovingImport}
          item={selectedImport}
          onApprove={(knowledgeId, id) => void handleApproveImport(knowledgeId, id)}
          onResume={(knowledgeId, id) => void handleResumeImport(knowledgeId, id)}
        />
      </div>

      {isCreateKnowledgeOpen && (
        <CreateKnowledgeDialog
          isSubmitting={isSubmittingKnowledge}
          onCreate={handleCreateKnowledge}
          onOpenChange={setIsCreateKnowledgeOpen}
        />
      )}

      {createImportKnowledgeId !== null && knowledgeItems.length > 0 && (
        <CreateImportDialog
          initialKnowledgeId={createImportKnowledgeId}
          isSubmitting={isSubmittingImport}
          knowledgeItems={knowledgeItems}
          onCreate={handleCreateImport}
          onOpenChange={(open) => {
            if (!open) {
              setCreateImportKnowledgeId(null);
            }
          }}
          ontologies={ontologies}
        />
      )}
    </div>
  );
}
