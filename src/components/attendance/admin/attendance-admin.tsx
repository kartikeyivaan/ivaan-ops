"use client";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AttemptsTab } from "./attempts-tab";
import { EmployeesTab } from "./employees-tab";
import { HolidaysTab } from "./holidays-tab";
import { QrTab } from "./qr-tab";
import { SettingsTab } from "./settings-tab";

export function AttendanceAdmin({ isSuperAdmin }: { isSuperAdmin: boolean }) {
  return (
    <Tabs defaultValue="employees">
      <TabsList className="h-auto flex-wrap">
        <TabsTrigger value="employees">Employees</TabsTrigger>
        <TabsTrigger value="settings">Office and rules</TabsTrigger>
        <TabsTrigger value="qr">QR</TabsTrigger>
        <TabsTrigger value="holidays">Holidays</TabsTrigger>
        <TabsTrigger value="attempts">Rejected punches</TabsTrigger>
      </TabsList>
      <TabsContent value="employees">
        <EmployeesTab isSuperAdmin={isSuperAdmin} />
      </TabsContent>
      <TabsContent value="settings">
        <SettingsTab isSuperAdmin={isSuperAdmin} />
      </TabsContent>
      <TabsContent value="qr">
        <QrTab isSuperAdmin={isSuperAdmin} />
      </TabsContent>
      <TabsContent value="holidays">
        <HolidaysTab />
      </TabsContent>
      <TabsContent value="attempts">
        <AttemptsTab />
      </TabsContent>
    </Tabs>
  );
}
