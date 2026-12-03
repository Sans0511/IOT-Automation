import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/lib/api-auth";
import {
  badRequestResponse,
  forbiddenResponse,
  isObjectId,
  notFoundResponse,
  unauthorizedResponse,
  serverErrorResponse,
} from "@/lib/api-helpers";
import { prisma } from "@/lib/prisma";
import { generateFarmReportData } from "@/lib/farm-report";
import { generateFarmReportExcelBuffer } from "@/lib/farm-report-excel";
import { generateFarmReportPdfBuffer } from "@/lib/farm-report-pdf";

export async function GET(request: NextRequest) {
  const user = getAuthenticatedUser(request);
  if (!user) {
    return unauthorizedResponse();
  }

  const { searchParams } = request.nextUrl;
  let farmId = searchParams.get("farmId");
  const deviceId = searchParams.get("deviceId");
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  const format = searchParams.get("format") ?? "json";
  const include = searchParams.get("include") === "all" ? "all" : "telemetry";

  if (!farmId || !isObjectId(farmId)) {
    const fallback = await prisma.farm.findFirst({
      where: user.role === "ADMIN" ? {} : { ownerId: user.id },
      select: { id: true },
      orderBy: { createdAt: "asc" },
    });
    farmId = fallback?.id ?? null;
  }

  if (!farmId || !isObjectId(farmId)) {
    return badRequestResponse("A valid farmId query parameter is required");
  }

  try {
    const farm = await prisma.farm.findUnique({
      where: { id: farmId },
      select: { id: true, ownerId: true },
    });

    if (!farm) {
      return notFoundResponse("Farm not found");
    }

    if (user.role !== "ADMIN" && farm.ownerId !== user.id) {
      return forbiddenResponse("You do not have access to this farm");
    }

    const reportData = await generateFarmReportData({
      farmId,
      deviceId,
      from,
      to,
      include,
    });

    if (!reportData) {
      return notFoundResponse("Farm report could not be generated");
    }

    if (format === "pdf") {
      const pdfBuffer = generateFarmReportPdfBuffer(reportData);
      const filename = `farm-report-${reportData.filters.farmName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${new Date().toISOString().slice(0, 10)}.pdf`;

      return new NextResponse(new Uint8Array(pdfBuffer), {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="${filename}"`,
        },
      });
    }

    if (format === "excel" || format === "xlsx") {
      const excelBuffer = generateFarmReportExcelBuffer(reportData);
      const filename = `farm-report-${reportData.filters.farmName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${new Date().toISOString().slice(0, 10)}.xlsx`;

      return new NextResponse(new Uint8Array(excelBuffer), {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="${filename}"`,
        },
      });
    }

    return NextResponse.json(reportData);
  } catch (error) {
    return serverErrorResponse("Generate farm report", error);
  }
}
