angular.module("umbraco").controller("autoBlockList.overview.controller", function (
    $q,
    $http,
    $route,
    editorService,
    overlayService,
    notificationsService) {

    var vm = this;
    vm.loadingTable = true;
    vm.loadingMacroTable = true;

    vm.selectedContent = [];
    vm.selectedMacroContent = [];

    var appSettings = {
        AutoBlockList: {
            BlockListEditorSize: "medium",
            SaveAndPublish: true,
            ConvertLabelsToUfm: false,
            NameFormatting: "[Block list] - {0}",
            AliasFormatting: "{0}BL",
            FolderNameForContentTypes: "[Rich text editor] - Components"
        }
    };

    vm.appSettings = JSON.stringify(appSettings, null, 4);

    var api = "/umbraco/backoffice/api/AutoBlockListApi/";
    var loadFailedMessage = "Failed to load. Try again or check logs for further information.";

    function showLoadError(err) {
        if (err.data && (err.data.message || err.data.Detail)) {
            notificationsService.error("Auto block list", err.data.message ?? err.data.Detail);
        } else {
            notificationsService.error("Auto block list", loadFailedMessage);
        }
    }

    // Lists and counts load on their own so one failing doesn't blank the other; again after a run.
    function load() {
        vm.loadingTable = true;
        vm.loadingMacroTable = true;

        reloadCounts();

        return $q.all({
            getAllContentWithNC: $http.get(api + "GetAllContentWithNC?page=1"),
            getAllContentWithTinyMce: $http.get(api + "GetAllContentWithTinyMce?page=1")
        }).then(function (promises) {
            vm.loadingMacroTable = false;
            vm.loadingTable = false;
            vm.pagedContent = promises.getAllContentWithNC.data;
            vm.pagedContentWithMacros = promises.getAllContentWithTinyMce.data;
        }, function (err) {
            vm.loadingMacroTable = false;
            vm.loadingTable = false;
            showLoadError(err);
        });
    }

    load();

    // Each box's description starts with how many pages are left.
    // The lead waits for the list, so the counts and the table appear together.
    function describe(counts, loading, left, text) {
        if (loading || !counts || counts.total === 0) {
            return text;
        }
        var lead = counts.needConverting > 0
            ? counts.needConverting + " of " + counts.total + " pages " + left + "."
            : "Every page is converted.";
        return lead + " " + text;
    }

    vm.contentDescription = function () {
        return describe(vm.ncCounts, vm.loadingTable, "still need converting", "Adds block lists next to the nested content on document types and copies each page's items into them.");
    };

    vm.macroDescription = function () {
        return describe(vm.macroCounts, vm.loadingMacroTable, "still have macros", "Converts all macros to block lists. It also converts the content to make it work with block list.");
    };

    function reloadCounts() {
        $http.get(api + "GetNCCounts").then(function (response) { vm.ncCounts = response.data; }, showLoadError);
        $http.get(api + "GetMacroCounts").then(function (response) { vm.macroCounts = response.data; }, showLoadError);
    }

    // Opens the converting overlay. Close stays hidden while a run goes; the overlay shows it again only if it can't connect.
    function openConverting(options, onSubmit) {
        var finish = function () {
            overlayService.close();
            document.body.classList.remove("hideClose");
        };

        document.body.classList.add("hideClose");

        overlayService.open(Object.assign({
            view: "/App_Plugins/AutoBlockList/components/overlays/converting.html",
            disableBackdropClick: true,
            disableEscKey: true,
            disableSubmitButton: true,
            submitButtonLabel: "Confirm",
            closeButtonLabel: "Close",
            submit: function () {
                onSubmit();
                finish();
            },
            close: finish
        }, options));
    }

    vm.toggleSelect = function (selectedArray, content) {
        var pos = vm.findIndex(selectedArray, content.id);

        if (pos !== -1) {
            selectedArray.splice(pos, 1);
        } else {
            selectedArray.push(content);
        }
    };

    vm.toggleSelectAll = function (pagedArray, selectedArray) {
        pagedArray.items.forEach(function (e) {
            if (vm.findIndex(selectedArray, e.id) === -1) {
                selectedArray.push(e);
            }
        });
    };

    vm.clearSelection = function (selectedArray) {
        selectedArray.splice(0, selectedArray.length);
    };

    vm.openContent = function (contentId) {
        var options = {
            id: contentId,
            size: "large",
            submit: function (model) {
                editorService.close();
            },
            close: function () {
                editorService.close();
            }
        };
        editorService.contentEditor(options);
    };

    vm.findIndex = function (arr, id) {
        return arr.findIndex(function (index) {
            return index.id === id;
        });
    };


    //Macro
    vm.paginatorMacro = function (page) {
        vm.loadingMacroTable = true;
        $http.get(api + "GetAllContentWithTinyMce?page=" + page).then(function (response) {
            vm.pagedContentWithMacros = response.data;
            vm.loadingMacroTable = false;
        }, function (err) {
            vm.loadingMacroTable = false;
            showLoadError(err);
        });
    };

    vm.nextMacroPage = function () {
        vm.paginatorMacro(vm.pagedContentWithMacros.pageNumber + 1);
    };

    vm.prevMacroPage = function () {
        vm.paginatorMacro(vm.pagedContentWithMacros.pageNumber - 1);
    };

    vm.goToMacroPage = function (pageNumber) {
        vm.paginatorMacro(pageNumber);
    };

    vm.convertMacro = function () {

        var confirmOptions = {
            title: "Confirm convert",
            view: "/App_Plugins/AutoBlockList/components/overlays/confirmMacro.html",
            submit: function () {
                openConverting({
                    title: "Converting",
                    content: vm.selectedMacroContent,
                    convertType: "Macro",
                    action: "Convert"
                }, function () {
                    vm.selectedMacroContent = [];
                    vm.paginatorMacro(vm.pagedContentWithMacros.pageNumber);
                    reloadCounts();
                });
            }
        }

        overlayService.confirm(confirmOptions);
    }

    vm.convertAllMacros = function () {
        convertAll("Macro", "/App_Plugins/AutoBlockList/components/overlays/confirmMacro.html", "Convert all macros", vm.macroCounts);
    };

    vm.removeAllMacros = function () {

        var confirmOptions = {
            title: "Confirm delete macros",
            view: "/App_Plugins/AutoBlockList/components/overlays/confirmDeleteMacro.html",
            submit: function () {
                openConverting({
                    title: "Deleting macros...",
                    convertType: "Macro",
                    action: "RemoveAll"
                }, function () {
                    $route.reload();
                });
            }
        }

        overlayService.confirm(confirmOptions);
    }

    //NC
    vm.paginator = function (page) {
        vm.loadingTable = true;
        $http.get(api + "GetAllContentWithNC?page=" + page).then(function (response) {
            vm.pagedContent = response.data;
            vm.loadingTable = false;
        }, function (err) {
            vm.loadingTable = false;
            showLoadError(err);
        });
    };

    vm.nextPage = function () {
        vm.paginator(vm.pagedContent.pageNumber + 1);
    };

    vm.prevPage = function () {
        vm.paginator(vm.pagedContent.pageNumber - 1);
    };

    vm.goToPage = function (pageNumber) {
        vm.paginator(pageNumber);
    };

    vm.convertContent = function () {

        var confirmOptions = {
            title: "Confirm convert",
            view: "/App_Plugins/AutoBlockList/components/overlays/confirm.html",
            submit: function () {
                openConverting({
                    title: "Converting",
                    content: vm.selectedContent,
                    convertType: "NC",
                    action: "Convert"
                }, function () {
                    vm.selectedContent = [];
                    vm.goToPage(vm.pagedContent.pageNumber);
                    reloadCounts();
                });
            }
        }

        overlayService.confirm(confirmOptions);
    }

    vm.convertAllContent = function () {
        convertAll("NC", "/App_Plugins/AutoBlockList/components/overlays/confirm.html", "Convert all pages", vm.ncCounts);
    };

    // The Convert all buttons end up here: confirm, then run ConvertAll with no content.
    function convertAll(convertType, confirmView, confirmTitle, counts) {
        overlayService.confirm({
            title: confirmTitle,
            view: confirmView,
            needConverting: counts ? counts.needConverting : 0,
            submit: function () {
                openConverting({
                    title: "Converting",
                    convertType: convertType,
                    action: "ConvertAll"
                }, function () {
                    vm.selectedContent = [];
                    vm.selectedMacroContent = [];
                    load();
                });
            }
        });
    }

    vm.removeAllNestedContent = function () {

        var confirmOptions = {
            title: "Confirm delete nested content",
            view: "/App_Plugins/AutoBlockList/components/overlays/confirmDeleteNC.html",
            submit: function () {
                openConverting({
                    title: "Deleting nested content...",
                    convertType: "NC",
                    action: "RemoveAll"
                }, function () {
                    $route.reload();
                });
            }
        }

        overlayService.confirm(confirmOptions);
    }
});
