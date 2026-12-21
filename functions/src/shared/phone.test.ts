import {describe, expect, it} from "vitest";
import {formatPhone10, normalizeGstin, normalizeIndianPhone} from "./phone";

describe("normalizeIndianPhone", () => {
    it.each([
        ["9829041235", "9829041235"],
        ["+91 98290 41235", "9829041235"],
        ["91-98290-41235", "9829041235"],
        ["098290 41235", "9829041235"],
        ["(+91) 6000000000", "6000000000"],
        [9829041235, "9829041235"],
    ])("accepts %s", (input, out) => expect(normalizeIndianPhone(input)).toBe(out));

    it.each([
        ["5829041235"], // must start 6 to 9
        ["982904123"], // 9 digits
        ["98290412351234567890123456"], // the old manualLeads bug: 26 digits
        ["929829041235"], // 12 digits not starting 91
        [""],
        [null],
        [undefined],
        [{}],
    ])("rejects %s", (input) => expect(normalizeIndianPhone(input as unknown)).toBeNull());
});

describe("normalizeGstin", () => {
    it("upper-cases and strips spaces", () => {
        expect(normalizeGstin(" 08abcde1234f1z5 ")).toBe("08ABCDE1234F1Z5");
        expect(normalizeGstin("08 ABCDE 1234 F1Z5")).toBe("08ABCDE1234F1Z5");
    });
    it("rejects wrong shapes", () => {
        expect(normalizeGstin("08ABCDE1234F1X5")).toBeNull(); // 14th char must be Z
        expect(normalizeGstin("8ABCDE1234F1Z5")).toBeNull();
        expect(normalizeGstin(123)).toBeNull();
    });
});

it("formats 10 digits as 5 + 5", () => expect(formatPhone10("9829041235")).toBe("98290 41235"));
