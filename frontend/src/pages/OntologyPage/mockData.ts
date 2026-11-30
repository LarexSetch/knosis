import type { OntologyDocument } from './types';

export function createMockDocument(): OntologyDocument {
  return {
    elements: [
      {
        label: 'person',
        name: 'Человек',
        summary: 'Сотрудник или участник команды.',
        meta: { color: '#525252', position: { x: 40, y: 120 } },
        associations: [
          {
            label: 'person-scope',
            name: 'Участие в проектах',
            summary: 'Проекты, в которых участвует человек.',
            elementLabels: ['team', 'project'],
            elementsAll: false,
          },
        ],
      },
      {
        label: 'team',
        name: 'Команда',
        summary: 'Группа людей, работающих вместе.',
        meta: { color: '#525252', position: { x: 300, y: 40 } },
        associations: [],
      },
      {
        label: 'project',
        name: 'Проект',
        summary: 'Рабочая инициатива с определённой целью.',
        meta: { color: '#525252', position: { x: 300, y: 200 } },
        associations: [],
      },
      {
        label: 'role',
        name: 'Роль',
        summary: 'Функция человека в команде или проекте.',
        meta: { color: '#525252', position: { x: 560, y: 120 } },
        associations: [],
      },
    ],
    relations: [
      {
        label: 'person-team',
        name: 'участник',
        summary: 'Человек входит в команду.',
        sourceElementLabel: 'person',
        targetElementLabel: 'team',
      },
      {
        label: 'person-project',
        name: 'создатель',
        summary: 'Человек создал проект.',
        sourceElementLabel: 'person',
        targetElementLabel: 'project',
      },
      {
        label: 'team-role',
        name: 'назначает',
        summary: 'Команда назначает роль.',
        sourceElementLabel: 'team',
        targetElementLabel: 'role',
      },
      {
        label: 'project-role',
        name: 'использует',
        summary: 'Проект использует роль.',
        sourceElementLabel: 'project',
        targetElementLabel: 'role',
      },
    ],
    contexts: [],
  };
}

export function createEmptyDocument(): OntologyDocument {
  return { elements: [], relations: [], contexts: [] };
}
