export interface EquipmentLocationRelations {
  room: { name: string } | null;
  warehouse: { name: string } | null;
  employee: {
    surname: string;
    firstName: string;
    patronymic: string | null;
  } | null;
  repairOrganization: { name: string } | null;
}

export function getEquipmentCurrentLocation(
  equipment: EquipmentLocationRelations,
): string | null {
  if (equipment.room) {
    return `Кабинет: ${equipment.room.name}`;
  }
  if (equipment.warehouse) {
    return `Склад: ${equipment.warehouse.name}`;
  }
  if (equipment.employee) {
    const employeeName = [
      equipment.employee.surname,
      equipment.employee.firstName,
      equipment.employee.patronymic,
    ]
      .filter((part): part is string => part !== null)
      .join(' ');
    return `Сотрудник: ${employeeName}`;
  }
  if (equipment.repairOrganization) {
    return `Ремонтная организация: ${equipment.repairOrganization.name}`;
  }

  return null;
}
