"""Manage only Pallet Finder's standalone browser windows, never browser processes."""
import ctypes
from ctypes import wintypes
import time

TITLE='Поиск палет · Склад'


def _api():
    user=ctypes.WinDLL('user32',use_last_error=True)
    user.GetWindowTextW.argtypes=[wintypes.HWND,wintypes.LPWSTR,ctypes.c_int]
    user.GetClassNameW.argtypes=[wintypes.HWND,wintypes.LPWSTR,ctypes.c_int]
    user.IsWindowVisible.argtypes=[wintypes.HWND]
    user.IsWindow.argtypes=[wintypes.HWND]
    user.PostMessageW.argtypes=[wintypes.HWND,wintypes.UINT,wintypes.WPARAM,wintypes.LPARAM]
    user.IsIconic.argtypes=[wintypes.HWND]
    user.ShowWindow.argtypes=[wintypes.HWND,ctypes.c_int]
    user.SetForegroundWindow.argtypes=[wintypes.HWND]
    return user


def _matches(user,handle):
    title=ctypes.create_unicode_buffer(512);kind=ctypes.create_unicode_buffer(128)
    user.GetWindowTextW(handle,title,len(title));user.GetClassNameW(handle,kind,len(kind))
    # A regular Edge/Chrome window has a browser suffix. Only our bare app title matches.
    return title.value==TITLE and kind.value=='Chrome_WidgetWin_1'


def windows():
    user=_api();found=[]
    callback=ctypes.WINFUNCTYPE(wintypes.BOOL,wintypes.HWND,wintypes.LPARAM)
    @callback
    def collect(handle,_):
        if user.IsWindowVisible(handle) and _matches(user,handle):found.append(int(handle))
        return True
    user.EnumWindows(collect,0)
    return found


def activate(timeout=0):
    deadline=time.monotonic()+timeout
    while True:
        found=windows()
        if found:
            user=_api();handle=found[-1]
            if user.IsIconic(handle):user.ShowWindow(handle,9)
            user.SetForegroundWindow(handle)
            return True
        if time.monotonic()>=deadline:return False
        time.sleep(.1)


def close(timeout=10):
    user=_api();handles=windows()
    for handle in handles:
        if _matches(user,handle):user.PostMessageW(handle,0x0010,0,0)
    deadline=time.monotonic()+timeout
    while any(user.IsWindow(handle) and _matches(user,handle) for handle in handles):
        if time.monotonic()>=deadline:
            raise RuntimeError('Не удалось закрыть старое окно. Закройте его и запустите приложение ещё раз.')
        time.sleep(.1)
