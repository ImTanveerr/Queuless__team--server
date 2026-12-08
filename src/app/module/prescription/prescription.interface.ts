export type MealTimingValue = "BEFORE_MEAL" | "AFTER_MEAL";

export interface IPrescriptionMedicineInput {
    name: string;
    dosage?: string | null;
    morning: boolean;
    noon: boolean;
    night: boolean;
    mealTiming: MealTimingValue;
    duration?: string | null;
    notes?: string | null;
}

export interface IPrescriptionTestInput {
    name: string;
    notes?: string | null;
}

export interface ICreatePrescriptionPayload {
    appointmentId: string;
    followUpDate: string;
    /** General advice. */
    instructions?: string | null;
    medicines: IPrescriptionMedicineInput[];
    tests: IPrescriptionTestInput[];
}

export interface IUpdatePrescriptionPayload {
    followUpDate?: string;
    instructions?: string | null;
    /** When given, replaces the whole list. */
    medicines?: IPrescriptionMedicineInput[];
    tests?: IPrescriptionTestInput[];
}
