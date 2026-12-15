angular.module("umbraco").controller("autoBlockList.converting.controller", function (
    $http,
    $scope,
    assetsService,
    notificationsService) {

    var vm = this;
    vm.report = [];
    vm.showReport = false;
    vm.task = "";
    vm.currentTask = "";
    vm.item = "";
    vm.counts = null;
    vm.lines = [];
    var total = null;
    var done = 0;
    var removing = $scope.model.action === "RemoveAll";
    var runName = removing ? "The removal" : "The conversion";

    if ($scope.model.content != undefined) {
        setTitle($scope.model.content[0].name);
    }

    var signalRScript = Umbraco.Sys.ServerVariables.umbracoSettings.umbracoPath + "/lib/signalr/signalr.min.js";

    // A run ends once: with Done, or when it stops without it. Whichever comes first wins.
    var ended = false;
    var connection = null;

    assetsService.loadJs(signalRScript).then(function () {
        if (ended) { return; }

        // loadJs resolves even when the script didn't load.
        if (!window.signalR) {
            showConnectFailed();
            return;
        }

        // No withAutomaticReconnect: a dropped connection gets a new id the server doesn't know, so a run can't continue over it.
        connection = new signalR.HubConnectionBuilder().withUrl("/umbraco/AutoBlockList/SyncHub").build();

        connection.onclose(function () {
            $scope.$evalAsync(function () {
                // The server carries on without the connection, so don't say the run stopped.
                stop("The connection to the server was lost", runName + " may still be running. " + (removing ? "Check Settings" : "Reload the dashboard") + " to see what's left before you start again.");
            });
        });

        connection.start().then(function () {
            $http({
                method: "POST",
                url: "/umbraco/backoffice/api/AutoBlockListApi/" + $scope.model.action + $scope.model.convertType,
                data: {
                    Contents: $scope.model.content,
                    ConnectionId: connection.connectionId
                }
            }).then(null, function (err) {
                // Only Done ends a run: a host can cut off a long request with a 5xx or no answer while the run goes on,
                // and the server sends Done even when the run fails. A 4xx means the server refused it, so no run started.
                var status = err && err.status;
                if (status >= 400 && status < 500) {
                    stop(runName + " stopped before it finished", "The server returned an error. " + (removing ? "Items not listed here weren't removed." : "Pages not listed here weren't converted.") + " Check logs for further details");
                }
            });
        }, showConnectFailed);

        connection.on("AddReport", function (report) {
            if (ended) { return; }
            vm.report.push(report);
            $scope.$apply();
        });

        connection.on("CurrentTask", function (task) {
            vm.currentTask = task;
            $scope.$apply();
        });

        connection.on("UpdateStep", function (task) {
            vm.task = task;
            $scope.$apply();
        });

        connection.on("UpdateItem", function (item) {
            if (ended) { return; }
            vm.item = item;
            $scope.$apply();
        });

        connection.on("SetTitle", function (item) {
            if (ended) { return; }
            setTitle(item);
            $scope.$apply();
        });

        connection.on("SetTotal", function (count) {
            if (ended) { return; }
            total = count;
            setSubTitle(done);
            $scope.$apply();
        });

        connection.on("SetSubTitle", function (count) {
            if (ended) { return; }
            done = count;
            setSubTitle(done);
            $scope.$apply();
        });

        connection.on("Done", function () {
            if (ended) {
                return;
            }
            ended = true;
            showReport(null);
            closeConnection();
            $scope.$apply();
        });
    });

    $scope.$on("$destroy", function () {
        ended = true;
        closeConnection();
    });

    function closeConnection() {
        if (connection) {
            connection.stop();
        }
    }

    function showConnectFailed() {
        if (ended) {
            return;
        }
        ended = true;
        $scope.$evalAsync(function () {
            vm.connectFailed = true;
            // Nothing runs, so there's nothing to confirm: offer Close alone.
            $scope.model.title = "Couldn't connect";
            $scope.model.subtitle = "";
            $scope.model.hideSubmitButton = true;
            document.body.classList.remove("hideClose");
        });
    }

    // Ends a run that didn't send Done, with a failed line on top. Does nothing if the run already ended.
    function stop(task, errorMessage) {
        if (ended) {
            return;
        }
        ended = true;
        showReport({ status: 2, task: task, errorMessage: errorMessage });
        closeConnection();
    }

    function showReport(stoppedLine) {
        vm.showReport = true;
        $scope.model.disableSubmitButton = false;
        document.body.classList.add("hideClose");

        // Failed lines first, then skipped, then the rest in the order they came; within failed and skipped, a page's own line comes before its step lines.
        vm.lines = vm.report.slice().sort(function (a, b) { return rank(a) - rank(b); });

        if (stoppedLine) {
            vm.lines.unshift(stoppedLine);
        }

        if (removing) {
            if (stoppedLine) {
                notificationsService.error("Auto block list", stoppedLine.task + ". See the report.");
            } else if (vm.report.some(function (line) { return line.status == 2; })) {
                notificationsService.error("Auto block list", "Removing failed. See the report.");
            } else {
                notificationsService.success("Auto block list", "successfully removed all " + ($scope.model.convertType == "NC" ? "nested content" : "macros"));
            }
            return;
        }

        $scope.model.title = "Conversion report";
        if (total !== null) {
            $scope.model.subtitle = done + " of " + total + " done";
        }

        var pages = vm.report.filter(function (line) { return line.isItem; });
        var failedPages = countByStatus(pages, 2);
        if (pages.length > 0) {
            vm.counts = { converted: countByStatus(pages, 0), skipped: countByStatus(pages, 1), failed: failedPages };
        }

        if (stoppedLine) {
            notificationsService.error("Auto block list", stoppedLine.task + ". See the report.");
        } else if (failedPages > 0) {
            notificationsService.error("Auto block list", failedPages + (failedPages === 1 ? " page" : " pages") + " failed to convert. See the report.");
        } else if (vm.report.some(function (line) { return line.status == 2; })) {
            notificationsService.error("Auto block list", "The conversion failed. See the report.");
        } else {
            notificationsService.success("Auto block list", "successfully converted everything.");
        }
    }

    // Array.prototype.sort is stable, so lines with the same rank keep their order.
    function rank(line) {
        if (line.status == 2) {
            return line.isItem ? 0 : 1;
        }
        if (line.status == 1) {
            return line.isItem ? 2 : 3;
        }
        return 4;
    }

    function countByStatus(lines, status) {
        return lines.filter(function (line) { return line.status == status; }).length;
    }

    function setTitle(item) {
        $scope.model.title = "Converting '" + item + "'";
       
    };

    function setSubTitle(count) {
        if (total !== null) {
            $scope.model.subtitle = count + " of " + total + " converted";
        }
    };
});