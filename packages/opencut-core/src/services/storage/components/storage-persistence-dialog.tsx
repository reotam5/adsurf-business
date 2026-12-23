"use client";

import { Button } from "../../../components/ui/button.js";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../../components/ui/dialog.js";
import { useStoragePersistence } from "../use-storage-persistence.js";

export function StoragePersistenceDialog() {
  const { showDialog, onConfirm, onDismiss } = useStoragePersistence();

  return (
    <Dialog open={showDialog} onOpenChange={(open) => !open && onDismiss()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Don't lose your projects</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <p className="text-base text-muted-foreground">
            Your browser can automatically delete your projects when storage runs low.
          </p>
          <p className="text-base text-muted-foreground">Allow OpenCut to protect them?</p>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onDismiss}>
            Not now
          </Button>
          <Button onClick={onConfirm}>Allow</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
