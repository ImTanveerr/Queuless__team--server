export interface IDiagnosticTestPayload {
    name: string;
    category?: string | null;
    description?: string | null;
    preparation?: string | null;
    price: number;
    isActive?: boolean;
}

/** A test as the doctor sends it: a catalog test plus an optional note. */
export interface IPrescribedTestInput {
    diagnosticTestId: string;
    notes?: string | null;
}

/** A prescribed test ready to be saved on the prescription (catalog name and price copied in). */
export interface IResolvedPrescribedTest {
    diagnosticTestId: string;
    name: string;
    price: number;
    notes: string | null;
}
